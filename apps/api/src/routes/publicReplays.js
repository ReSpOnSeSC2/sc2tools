"use strict";

const express = require("express");
const rateLimitModule = require("express-rate-limit");
const { parseFilters } = require("../util/parseQuery");
const { validateCasualtyEvents } = require("../validation/casualtyEvents");
const { publicArchiveOverview } = require("./publicReplaySummary");
const { validPlayerSlug } = require("../util/publicPlayerConfig");
const { isPublicReplayReference } = require("../util/publicReplayReference");
const { approximateMmr } = require("../util/leagueBands");
const { isBarcodeName } = require("../util/barcodeName");
const { mountPublicReplayDownloads } = require("./publicReplayDownloads");

const rateLimit =
  /** @type {any} */ (rateLimitModule).default || rateLimitModule;

const PUBLIC_REPLAYS_RATE_LIMIT_PER_MIN = 300;

/**
 * Explicitly opt-in replay archive. Replay rows, matched Twitch/YouTube links,
 * and original-file downloads are public once the owner enables sharing.
 * Per-game analysis uses the standard account auth gate while still resolving
 * data through the shared owner's identity. Every response is reconstructed
 * from allow-listed fields.
 *
 * @typedef {{
 *   replayLibrary: import('../services/replayLibrary').ReplayLibraryService,
 *   users: import('../services/types').UsersService,
 *   gameVods: {resolveForGames(userId:string, games:object[], opts?:object): Promise<any>},
 *   perGame: import('../services/types').PerGameComputeService,
 *   replayFiles?: import('../services/replayFiles').ReplayFilesService|null,
 *   auth: import('express').RequestHandler,
 *   downloadSecret?: Buffer|string,
 *   rateLimitPerMinute?: number,
 * }} PublicReplayDependencies
 */
/** @param {PublicReplayDependencies} deps */
function buildPublicReplaysRouter(deps) {
  if (
    !deps?.replayLibrary
    || !deps?.users
    || !deps?.gameVods
    || !deps?.perGame
    || typeof deps?.auth !== "function"
  ) {
    throw new Error("buildPublicReplaysRouter: replay services required");
  }
  const router = express.Router();
  const max =
    typeof deps.rateLimitPerMinute === "number" && deps.rateLimitPerMinute > 0
      ? deps.rateLimitPerMinute
      : PUBLIC_REPLAYS_RATE_LIMIT_PER_MIN;
  const limiter = rateLimit({
    windowMs: 60 * 1000,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    // Next server-renders public archives, so all viewers can share one web
    // egress IP. Include the player archive slug to prevent traffic to one
    // shared page from exhausting every player's replay-page bucket.
    keyGenerator: (/** @type {import('express').Request} */ req) =>
      `${req.ip}:${String(req.params.handle || "")}`,
    message: { error: { code: "rate_limited", message: "rate_limited" } },
  });
  const downloadLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: Math.min(max, 20),
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (/** @type {import('express').Request} */ req) =>
      [req.ip, req.params.handle || "", req.route.path.endsWith("/file") ? "file" : "download"].join(":"),
    message: { error: { code: "rate_limited", message: "rate_limited" } },
  });

  router.get("/public/replays/:handle", limiter, async (req, res, next) => {
    try {
      const shared = await deps.users.resolveReplaySharing(
        String(req.params.handle || ""),
      );
      if (!shared) return neutralNotFound(res);

      if (req.query.fields === "profile") {
        publicNoStore(res);
        res.json({ profile: publicProfile(shared.profile), items: [], page: { hasMore: false } });
        return;
      }

      // Detector view: a visitor sees, filters and searches the labels the
      // classifier gave each replay, never the owner's build check-in or
      // opponent correction.
      const page = await deps.replayLibrary.list(
        shared.userId,
        { ...parseReplayListQuery(req.query), view: "detector", withSummary: true },
      );
      const vods = await resolveVods(
        deps.gameVods,
        shared.userId,
        page.sourceGames,
      );
      publicNoStore(res);
      res.json({
        profile: publicProfile(shared.profile),
        items: page.items.filter((item) => isPublicReplayReference(item.publicReference)).map((item) =>
          publicReplayItem(
            item,
            linksFor(vods, item.gameId),
            Boolean(deps.replayFiles),
          ),
        ),
        page: pageEnvelope(page),
        ...publicArchiveOverview(page),
      });
    } catch (err) {
      next(err);
    }
  });

  router.get("/public/replays/:handle/:gameId/card", limiter, publicReplayCardHandler(deps));
  router.get(
    "/public/replays/:handle/:gameId",
    limiter,
    deps.auth,
    async (req, res, next) => {
      try {
        const shared = await deps.users.resolveReplaySharing(
          String(req.params.handle || ""),
        );
        if (!shared) return neutralNotFound(res);

        const detail = await sharedReplayDetail(deps, shared.userId, String(req.params.gameId || ""));
        if (!detail || !isPublicReplayReference(detail.game.publicReference)) return neutralNotFound(res);
        const gameId = detail.game.gameId;

        const { filters, result, matchup, search } = parseReplayListQuery(req.query);
        const [macro, build, vods, neighbors] = await Promise.all([
          readOptional(() => deps.perGame.macroBreakdown(shared.userId, gameId)),
          readOptional(() => deps.perGame.buildOrder(shared.userId, gameId)),
          resolveVods(deps.gameVods, shared.userId, [detail.sourceGame]),
          readOptional(() => deps.replayLibrary.neighbors(shared.userId, gameId, { filters, result, matchup, search, publicReferences: true })),
        ]);
        publicNoStore(res);
        res.json({
          profile: publicProfile(shared.profile),
          game: publicReplayItem(
            detail.game,
            [],
            Boolean(deps.replayFiles),
          ),
          macroBreakdown: publicMacroBreakdown(macro),
          buildOrder: publicBuildOrder(build, {
            reference: detail.game.publicReference,
            myBuild: detail.game.myBuild,
            oppStrategy: detail.game.opponent?.strategy,
          }),
          streams: publicStreamLinks(linksFor(vods, detail.game.gameId)),
          neighbors: publicReplayNeighbors(neighbors),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  mountPublicReplayDownloads(router, { files: deps.replayFiles, limiter: downloadLimiter, secret: deps.downloadSecret,
    read: (handle, replay) => publicDownloadTarget(deps, handle, replay) });

  return router;
}

/** @param {PublicReplayDependencies} deps @param {string} userId @param {string} requested */
function sharedReplayDetail(deps, userId, requested) {
  const reference = isPublicReplayReference(requested);
  return deps.replayLibrary.getDetail(userId, requested, { view: "detector", ...(reference ? { publicReference: true } : {}) });
}

/** @param {PublicReplayDependencies} deps @param {string} handle @param {string} requested */
async function publicDownloadTarget(deps, handle, requested) {
  const shared = await deps.users.resolveReplaySharing(handle);
  if (!shared) return null;
  const detail = await sharedReplayDetail(deps, shared.userId, requested);
  const reference = detail?.game.publicReference;
  if (!detail || !isPublicReplayReference(reference)) return null;
  return { handle: publicProfile(shared.profile).handle, userId: shared.userId, gameId: detail.game.gameId, reference };
}

/** @param {PublicReplayDependencies} deps @returns {import('express').RequestHandler} */
function publicReplayCardHandler(deps) {
  return async (req, res, next) => {
    try {
      const reference = req.params.gameId;
      if (!isPublicReplayReference(reference)) return neutralNotFound(res);
      const shared = await deps.users.resolveReplaySharing(String(req.params.handle || ""));
      if (!shared) return neutralNotFound(res);
      const detail = await sharedReplayDetail(deps, shared.userId, reference);
      if (detail?.game.publicReference !== reference) return neutralNotFound(res);
      const { handle, displayName } = publicProfile(shared.profile);
      const game = publicReplayItem(detail.game, [], Boolean(deps.replayFiles));
      publicNoStore(res);
      res.json({ profile: { handle, displayName }, game: {
        result: game.result, matchup: game.matchup, map: game.map, durationSec: game.durationSec,
        myBuild: game.myBuild, oppStrategy: game.opponent.strategy, date: game.date,
        replayAvailable: game.replayAvailable,
      } });
    } catch (err) {
      next(err);
    }
  };
}

/** @param {Record<string, unknown>} raw */
function parseReplayListQuery(raw) {
  const query = raw && typeof raw === "object" ? raw : {};
  return {
    filters: parseFilters(query),
    limit: firstQueryValue(query.limit),
    cursor: firstQueryValue(query.cursor),
    search: firstQueryValue(query.search),
    result: firstQueryValue(query.result),
    matchup: firstQueryValue(query.matchup),
    sort: firstQueryValue(query.sort),
  };
}

/** @param {unknown} value */
function firstQueryValue(value) {
  if (typeof value === "string" || typeof value === "number") return value;
  if (!Array.isArray(value)) return undefined;
  const first = value[0];
  return typeof first === "string" || typeof first === "number"
    ? first
    : undefined;
}

/** @param {unknown} raw */
function publicReplayNeighbors(raw) {
  if (!raw) return undefined;
  const row = objectOrEmpty(raw);
  return { olderGameId: isPublicReplayReference(row.olderGameId) ? row.olderGameId : null,
    newerGameId: isPublicReplayReference(row.newerGameId) ? row.newerGameId : null };
}

/** @param {unknown} profile */
function publicProfile(profile) {
  const row = objectOrEmpty(profile);
  return {
    handle: boundedString(row.handle, 64) || "player",
    displayName: boundedString(row.displayName, 80) || "SC2 Player",
    ...(validPlayerSlug(row.profileHandle) ? { profileHandle: row.profileHandle } : {}),
  };
}

/** @param {unknown} raw @param {unknown} rawLinks @param {boolean} [downloadsEnabled] */
function publicReplayItem(raw, rawLinks, downloadsEnabled = true) {
  const row = objectOrEmpty(raw);
  const opponent = objectOrEmpty(row.opponent);
  // Rows come from the library's detector view. Should an owner-view row
  // ever arrive, its build check-in or opponent correction still never
  // reaches a visitor.
  const myBuild = row.buildPlanned === true ? row.detectedBuild : row.myBuild;
  const oppStrategy = row.oppStrategyPlanned === true
    ? row.detectedOppStrategy
    : opponent.strategy;
  return {
    gameId: isPublicReplayReference(row.publicReference) ? row.publicReference : null,
    date: safeDateString(row.date),
    result: boundedString(row.result, 24),
    map: boundedString(row.map, 200),
    durationSec: boundedNumber(row.durationSec, 0, 86_400, true),
    playerCount: boundedNumber(row.playerCount, 1, 16, true),
    matchFormat: validReplayFormat(row.matchFormat),
    myRace: boundedString(row.myRace, 24),
    myBuild: boundedString(myBuild, 200),
    myMmr: boundedNumber(row.myMmr, 0, 9_999, true),
    macroScore: boundedNumber(row.macroScore, 0, 100, false),
    opponent: {
      displayName: "Opponent",
      race: boundedString(opponent.race, 24),
      mmr: approximateMmr(opponent.mmr),
      strategy: boundedString(oppStrategy, 200),
    },
    matchup: validMatchup(row.matchup),
    replayAvailable: downloadsEnabled && row.replayAvailable === true,
    replaySizeBytes: downloadsEnabled
      ? boundedNumber(
        row.replaySizeBytes,
        1,
        1024 * 1024 * 1024,
        true,
      )
      : null,
    streams: publicStreamLinks(rawLinks),
  };
}

/** @param {unknown} raw */
function publicMacroBreakdown(raw) {
  const source = objectOrEmpty(raw);
  if (source.ok !== true) return null;
  const casualties = publicCasualtyEvents(source.casualty_events);
  const out = {
    ok: true,
    macro_score: boundedNumber(source.macro_score, 0, 100, false),
    race: boundedString(source.race, 24),
    game_length_sec: boundedNumber(source.game_length_sec, 0, 86_400, true),
    raw: publicMacroRaw(source.raw),
    all_leaks: publicLeaks(source.all_leaks, 50),
    top_3_leaks: publicLeaks(source.top_3_leaks, 3),
    stats_events: publicStatsEvents(source.stats_events),
    opp_stats_events: publicStatsEvents(source.opp_stats_events),
    ...(casualties !== undefined ? { casualty_events: casualties } : {}),
  };
  return out;
}

/**
 * Keep exact casualty counts available in shared replays and reviews without
 * carrying any source identity metadata. Never turn an absent or malformed
 * ledger into a partial list (or an apparent verified zero).
 * @param {unknown} raw
 */
function publicCasualtyEvents(raw) {
  if (!Array.isArray(raw) || !validateCasualtyEvents(raw)) return undefined;
  const out = [];
  for (const entry of raw) {
    const { time, owner, killer, category } = entry;
    const name = boundedString(entry.name, 64);
    if (name === null) return undefined;
    out.push({ time, owner, killer, category, name });
  }
  return out;
}

/** @param {unknown} raw */
function publicMacroRaw(raw) {
  const source = objectOrEmpty(raw);
  /** @type {Record<string, any>} */
  const out = {};
  for (const key of MACRO_NUMBER_FIELDS) {
    const value = boundedNumber(source[key], -1_000_000, 1_000_000, false);
    if (value !== null) out[key] = value;
  }
  out.supply_block_windows = publicSupplyWindows(source.supply_block_windows);
  out.opp_supply_block_windows = publicSupplyWindows(
    source.opp_supply_block_windows,
  );
  out.chrono_targets = arrayOrEmpty(source.chrono_targets)
    .slice(0, 100)
    .flatMap((entry) => {
      const row = objectOrEmpty(entry);
      const count = boundedNumber(row.count, 0, 10_000, true);
      if (count === null) return [];
      return [{
        name: boundedString(row.name, 100),
        building_name: boundedString(row.building_name, 100),
        count,
      }];
    });
  return out;
}

/** @param {unknown} raw */
function publicSupplyWindows(raw) {
  return arrayOrEmpty(raw).slice(0, 200).flatMap((entry) => {
    const row = objectOrEmpty(entry);
    const start = boundedNumber(row.start, 0, 86_400, false);
    const end = boundedNumber(row.end, 0, 86_400, false);
    if (start === null || end === null || end < start) return [];
    return [{
      start,
      end,
      blocked_sec: boundedNumber(row.blocked_sec, 0, 86_400, false),
      kind: boundedString(row.kind, 40),
    }];
  });
}

/** @param {unknown} raw @param {number} limit */
function publicLeaks(raw, limit) {
  return arrayOrEmpty(raw).slice(0, limit).map((entry) => {
    const row = objectOrEmpty(entry);
    return {
      name: boundedString(row.name, 160),
      detail: boundedString(row.detail, 500),
      penalty: boundedNumber(row.penalty, -1_000, 1_000, false),
      mineral_cost: boundedNumber(row.mineral_cost, 0, 10_000_000, false),
      time: boundedNumber(row.time, 0, 86_400, false),
    };
  });
}

/** @param {unknown} raw */
function publicStatsEvents(raw) {
  return arrayOrEmpty(raw).slice(0, 5_000).flatMap((entry) => {
    const source = objectOrEmpty(entry);
    const time = boundedNumber(source.time, 0, 86_400, false);
    if (time === null) return [];
    /** @type {Record<string, any>} */
    const out = { time };
    for (const key of STATS_NUMBER_FIELDS) {
      if (key === "time") continue;
      const value = boundedNumber(source[key], 0, 1_000_000_000, false);
      if (value !== null) out[key] = value;
    }
    return [out];
  });
}

/**
 * @param {unknown} raw perGame.buildOrder payload
 * @param {{myBuild?: unknown, oppStrategy?: unknown, reference?: unknown}} labels the replay's
 *   classifier labels (the library's detector view): the payload's own
 *   ``my_build`` / ``opp_strategy`` are the owner's effective labels, which a
 *   build check-in or an opponent correction may have replaced
 */
function publicBuildOrder(raw, labels) {
  const source = objectOrEmpty(raw);
  if (source.ok !== true) return null;
  return {
    ok: true,
    game_id: isPublicReplayReference(labels.reference) ? labels.reference : null,
    my_build: boundedString(labels.myBuild, 200),
    my_race: boundedString(source.my_race, 24),
    opp_strategy: boundedString(labels.oppStrategy, 200),
    opponent: "Opponent",
    opp_race: boundedString(source.opp_race, 24),
    map: boundedString(source.map, 200),
    result: boundedString(source.result, 24),
    events: publicBuildEvents(source.events),
    early_events: publicBuildEvents(source.early_events),
    opp_events: publicBuildEvents(source.opp_events),
    opp_early_events: publicBuildEvents(source.opp_early_events),
    my_status: validBuildStatus(source.my_status),
    opp_status: validBuildStatus(source.opp_status),
  };
}

/** @param {unknown} raw */
function publicBuildEvents(raw) {
  return arrayOrEmpty(raw).slice(0, 2_000).flatMap((entry) => {
    const row = objectOrEmpty(entry);
    const time = boundedNumber(row.time, 0, 86_400, false);
    const name = boundedString(row.name, 160);
    if (time === null || !name) return [];
    return [{
      time,
      time_display: boundedString(row.time_display, 16),
      name,
      display: boundedString(row.display, 160),
      race: boundedString(row.race, 24),
      category: boundedString(row.category, 40),
      tier: boundedNumber(row.tier, 0, 20, true),
      is_building: row.is_building === true,
    }];
  });
}

/** @param {unknown} raw */
function publicStreamLinks(raw) {
  return arrayOrEmpty(raw).slice(0, 8).flatMap((entry) => {
    const link = objectOrEmpty(entry);
    const platform = link.platform;
    const perspective = link.perspective;
    const url = safeProviderUrl(link.url, platform, perspective === "opponent");
    const offsetSec = boundedNumber(link.offsetSec, 0, 86_400, false);
    if (
      (platform !== "twitch" && platform !== "youtube")
      || (perspective !== "me" && perspective !== "opponent")
      || !url
      || offsetSec === null
    ) {
      return [];
    }
    return [{
      platform,
      perspective,
      playerName: perspective === "me" ? boundedString(link.playerName, 80) : null,
      url,
      offsetSec,
      videoId: perspective === "me" ? boundedString(link.videoId, 160) : null,
    }];
  });
}

/** @param {unknown} rawUrl @param {unknown} platform @param {boolean} anonymous */
function safeProviderUrl(rawUrl, platform, anonymous) {
  if (typeof rawUrl !== "string" || rawUrl.length > 2_048) return null;
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    if (platform === "twitch" && host !== "twitch.tv") return null;
    if (
      platform === "youtube"
      && host !== "youtube.com"
      && host !== "youtu.be"
    ) {
      return null;
    }
    if (anonymous && !anonymizeOpponentVodUrl(url, platform)) return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** @param {URL} url @param {unknown} platform */
function anonymizeOpponentVodUrl(url, platform) {
  const video = url.searchParams.get("v");
  const valid = platform === "twitch"
    ? /^\/videos\/\d{1,24}$/.test(url.pathname)
    : url.pathname === "/watch" && /^[A-Za-z0-9_-]{11}$/.test(video || "");
  if (!valid) return false;
  const time = url.searchParams.get("t");
  url.search = "";
  url.hash = "";
  if (platform === "youtube" && video) url.searchParams.set("v", video);
  if (time && /^(?:\d{1,5}s?|\d{1,2}h\d{1,2}m\d{1,2}s)$/.test(time)) url.searchParams.set("t", time);
  return true;
}

/** Recordings for a page anyone can open. One of a barcode's side of a game
 * would say who plays it, so there is none.
 * @param {any} gameVods @param {string} userId @param {unknown} sourceGames */
async function resolveVods(gameVods, userId, sourceGames) {
  const games = Array.isArray(sourceGames) ? sourceGames : [];
  try {
    const vods = await gameVods.resolveForGames(userId, games, { includeOpponent: true });
    for (const { gameId } of games.filter((game) => isBarcodeName(game?.opponent?.displayName))) {
      vods.linksByGameId[gameId] = linksFor(vods, gameId).filter((link) => link?.perspective !== "opponent");
    }
    return vods;
  } catch {
    return { configuredPlatforms: [], linksByGameId: {} };
  }
}

/** @param {any} vods @param {unknown} gameId */
function linksFor(vods, gameId) {
  if (typeof gameId !== "string") return [];
  const links = vods?.linksByGameId?.[gameId];
  return Array.isArray(links) ? links : [];
}

/** @param {() => Promise<unknown>} read */
async function readOptional(read) {
  try {
    return await read();
  } catch {
    return null;
  }
}

/** @param {{nextCursor?: string|null, hasMore?: boolean}} page */
function pageEnvelope(page) {
  const nextCursor = typeof page?.nextCursor === "string"
    ? page.nextCursor
    : null;
  return {
    nextCursor,
    hasMore: page?.hasMore === true || nextCursor !== null,
  };
}

/** @param {unknown} raw @param {number} max */
function boundedString(raw, max) {
  if (typeof raw !== "string") return null;
  const value = raw
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, max);
  return value || null;
}

/** @param {unknown} raw @param {number} min @param {number} max @param {boolean} integer */
function boundedNumber(raw, min, max, integer) {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  if (raw < min || raw > max) return null;
  return integer ? Math.trunc(raw) : raw;
}

/** @param {unknown} raw */
function safeDateString(raw) {
  if (typeof raw !== "string" && !(raw instanceof Date)) return null;
  const value = new Date(raw);
  return Number.isNaN(value.getTime()) ? null : value.toISOString();
}

/** @param {unknown} raw */
function validMatchup(raw) {
  return typeof raw === "string" && /^[PTZR]v[PTZR]$/.test(raw)
    ? raw
    : null;
}

/** @param {unknown} raw */
function validReplayFormat(raw) {
  return raw === "1v1" || raw === "team" || raw === "ffa" || raw === "other"
    ? raw
    : null;
}

/** @param {unknown} raw */
function validBuildStatus(raw) {
  return raw === "ok" || raw === "empty" || raw === "not_extracted"
    ? raw
    : undefined;
}

/** @param {unknown} raw @returns {Record<string, any>} */
function objectOrEmpty(raw) {
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? /** @type {Record<string, any>} */ (raw)
    : {};
}

/** @param {unknown} raw @returns {any[]} */
function arrayOrEmpty(raw) {
  return Array.isArray(raw) ? raw : [];
}

/** @param {import('express').Response} res */
function neutralNotFound(res) {
  publicNoStore(res);
  res.status(404).json({
    error: {
      code: "replay_library_not_found",
      message: "This replay archive is private or doesn't exist.",
    },
  });
}

/** @param {import('express').Response} res */
function publicNoStore(res) {
  res.set("Cache-Control", "no-store, max-age=0");
  res.set("X-Robots-Tag", "noindex, nofollow");
}

const MACRO_NUMBER_FIELDS = [
  "sq",
  "base_score",
  "supply_block_penalty",
  "race_penalty",
  "float_penalty",
  "injects_actual",
  "injects_expected",
  "chronos_actual",
  "chronos_expected",
  "mules_actual",
  "mules_expected",
  "supply_blocked_seconds",
  "mineral_float_spikes",
  "creep_tumors_queen",
  "creep_tumors_spread",
  "creep_tumors_total",
  "creep_tumors_lost",
  "first_tumor_sec",
];

const STATS_NUMBER_FIELDS = [
  "time",
  "food_used",
  "food_made",
  "food_workers",
  "minerals_collection_rate",
  "vespene_collection_rate",
  "minerals_current",
  "vespene_current",
  "minerals_used_in_progress",
  "vespene_used_in_progress",
  "army_value",
];

module.exports = {
  buildPublicReplaysRouter,
  PUBLIC_REPLAYS_RATE_LIMIT_PER_MIN,
  // Allow-list sanitizers shared with the Replay Review Exchange's scoped
  // analysis grant (services/reviewRedaction.js). They never spread input.
  publicMacroBreakdown,
  boundedString,
  boundedNumber,
  _internals: {
    parseReplayListQuery,
    publicReplayItem,
    publicMacroBreakdown,
    publicBuildOrder,
    publicStreamLinks,
  },
};
