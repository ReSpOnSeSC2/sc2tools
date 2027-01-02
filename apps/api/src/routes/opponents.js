"use strict";

const express = require("express");
const rateLimit = require("express-rate-limit").rateLimit;
const { LIMITS } = require("../config/constants");
const { BoundedRateLimitStore } = require("../middleware/boundedRateLimitStore");
const { SCOPES, VISIBILITIES, normalizeTags } = require("../services/notesPolicy");
const { parseFilters } = require("../util/parseQuery");
const { parseAnalysisGameIds } = require("../util/opponentAnalysisMembership");
const { isBarcodeName, shownPlayerName } = require("../util/barcodeName");
const { registerBarcodeRoutes, privateAnswer, BARCODE_PATHS } = require("./opponentBarcodeRoutes");

/** @param {{aliases?: unknown, live?: unknown}} query */
function invalidAliasRequest(query) {
  return query.aliases !== undefined && (query.aliases !== "1" || query.live !== undefined);
}

/**
 * The ladder context of a barcode opponent, without what it says about the
 * account. It cannot tell whether one of the account's characters was
 * removed after a report, or is withheld by SC2Pulse; the account record
 * can. So the other characters are left to that record, and the pro profile
 * stays only when the record shows the same one: the record is about the
 * exact handle, and the card about an SC2Pulse id that may not have been
 * checked yet. A check that fails counts as no.
 *
 * @param {any} intel
 * @param {() => Promise<import('../services/opponentAccountRecord').AccountRecord|null>|undefined} readRecord
 */
async function withoutUncheckedAccount(intel, readRecord) {
  let record = null;
  try {
    if (intel.pro) record = await readRecord();
  } catch {
    // Shown as no profile on record.
  }
  const hasPro = record?.status === "ready" && record.pro !== null && record.pro === shownPlayerName(intel.pro.nickname);
  return { ...intel, pro: hasPro ? intel.pro : null, linkedCharacters: [] };
}

/**
 * /v1/opponents — list and detail.
 *
 * @param {{
 *   opponents: import('../services/types').OpponentsService,
 *   identityMatcher?: import('../services/opponentIdentityMatcher').OpponentIdentityMatcherService,
 *   liveGameBroker?: Pick<import('../services/liveGameBroker').LiveGameBroker, 'latest'|'isTrustedDeviceGame'>,
 *   auth: import('express').RequestHandler,
 *   pulseIntel?: import('../services/pulseOpponentIntel').PulseOpponentIntelService,
 *   resolveLadderIdentity?: import('../services/types').OpponentsService['resolveLadderIdentity'],
 *   pulseLinks?: import('../services/pulseCharacterLinks').PulseCharacterLinkService,
 *   listPulseCharacterIds?: (userId: string) => Promise<string[]>,
 *   overlayLive?: import('../services/overlayLive').OverlayLiveService,
 *   community?: Pick<import('../services/community').CommunityService, 'opponentProfileAvailable'>,
 *   accountRecords?: Pick<import('../services/opponentAccountRecord').OpponentAccountRecordService, 'recordFor'|'labelsFor'>,
 * }} deps
 */
function buildOpponentsRouter(deps) {
  const router = express.Router().use(BARCODE_PATHS, privateAnswer).use(deps.auth);
  registerBarcodeRoutes(router, deps);

  // Both routes materialize the same detailed replay samples. Keep only
  // one comparison in memory at a time, even if a mobile client disconnects.
  // Release on settlement of the work, not on the response's close event.
  /** @typedef {{key: string, response: import("express").Response}} Subscriber */
  /** @type {{work: Promise<Record<string,any>|null>, subscriber?: Subscriber}|null} */
  let comparing = null;
  /** @param {import("express").Response} res */
  function comparisonBusy(res) {
    res.status(503).set({ "Cache-Control": "private, no-store", "Retry-After": "5" })
      .json({ error: { code: "identity_busy", message: "The site-wide replay search is busy." } });
  }
  /** Only a disconnected dossier can hand off its pending work, and only
   * to the same authenticated comparison. Never cache a completed answer,
   * share live-game state, or allow additional work into the memory slot.
   * @param {()=>Promise<Record<string,any>|null>} search @param {Subscriber} [subscriber] */
  function compare(search, subscriber) {
    if (comparing) {
      const prior = comparing.subscriber;
      if (!subscriber || !prior || prior.key !== subscriber.key || !prior.response.destroyed) return null;
      comparing.subscriber = subscriber;
      return comparing.work;
    }
    const work = Promise.resolve().then(() => search()).finally(() => { comparing = null; });
    comparing = { work, subscriber };
    return work;
  }

  const layoutLimit = rateLimit({
    windowMs: 60_000, limit: 5, standardHeaders: "draft-7", legacyHeaders: false,
    store: new BoundedRateLimitStore({ maxEntries: 4096 }),
    keyGenerator: req => req.auth?.userId || "anonymous",
    handler: (_req, res) => {
      res.status(429).set("Cache-Control", "private, no-store").json({ error: { code: "rate_limited" } });
    },
  });
  router.get("/opponents/:pulseId/identity-layout", layoutLimit, async (req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    try {
      if (!req.auth) throw new Error("auth_required");
      if (!deps.identityMatcher) {
        res.status(503).json({ error: { code: "feature_unavailable" } });
        return;
      }
      const layoutFor = req.query.candidate;
      if (typeof layoutFor !== "string" || !layoutFor || layoutFor.length > 128 || layoutFor !== layoutFor.trim()) {
        res.status(400).json({ error: { code: "invalid_candidate" } });
        return;
      }
      const aliases = req.query.aliases === "1";
      if (invalidAliasRequest(req.query)) {
        res.status(400).json({ error: { code: "invalid_alias_request" } });
        return;
      }
      if (comparing) return comparisonBusy(res);
      const result = await compare(deps.identityMatcher.findCandidates.bind(deps.identityMatcher,
        req.auth.userId, String(req.params.pulseId), { layoutFor, ...(aliases ? { aliases: true } : {}) }));
      if (result?.scope?.community?.status === "unavailable") return comparisonBusy(res);
      if (result?.status !== "layout") {
        res.status(404).json({ error: { code: "layout_unavailable" } });
        return;
      }
      res.json(result);
    } catch (err) {
      if (err instanceof Error && "code" in err && err.code === "group_layout_busy") {
        res.status(503).set("Retry-After", "5").json({ error: { code: "group_layout_busy" } });
        return;
      }
      next(err);
    }
  });

  router.get("/opponents", async (req, res, next) => {
    try {
      const auth = req.auth;
      if (!auth) throw new Error("auth_required");
      const limit = parseLimit(req.query.limit);
      const before = parseDate(req.query.before);
      const filters = parseFilters(req.query);
      const result = await deps.opponents.list(auth.userId, {
        limit,
        before,
        filters,
        ...(req.query.listDetails === "1" ? { includeListDetails: true } : {}),
      });
      res.set("Cache-Control", "private, no-store").json(result);
    } catch (err) {
      next(err);
    }
  });

  // Named searches require an owned dossier. Only barcodes allow a verified
  // active match in place of history. Search the
  // same-race replay database in a separate request, returning at most five
  // comparisons with an explicit unknown-player hypothesis.
  router.get(
    "/opponents/:pulseId/identity-candidates",
    async (req, res, next) => {
      try {
        const auth = req.auth;
        if (!auth) throw new Error("auth_required");
        if (!deps.identityMatcher) {
          res.status(503).json({ error: { code: "feature_unavailable" } });
          return;
        }
        const live = req.query.live === "1";
        const aliases = req.query.aliases === "1";
        if (invalidAliasRequest(req.query)) {
          res.status(400).set("Cache-Control", "private, no-store").json({ error: { code: "invalid_alias_request" } });
          return;
        }
        const current = live ? deps.liveGameBroker?.latest(auth.userId) : null;
        const key = typeof current?.gameKey === "string" ? current.gameKey : null;
        if (live && (!key || !deps.liveGameBroker?.isTrustedDeviceGame(auth.userId, key))) {
          res.status(404).json({ error: { code: "not_found" } });
          return;
        }
        const pulseId = String(req.params.pulseId);
        const limit = parseLimit(req.query.limit);
        const subscriber = live ? undefined
          : { key: JSON.stringify([auth.userId, pulseId, aliases, limit]), response: res };
        const work = compare(deps.identityMatcher.findCandidates.bind(deps.identityMatcher,
          auth.userId, pulseId, { limit, ...(live ? { live: current ?? null } : {}),
            ...(aliases ? { aliases: true } : {}) },
        ), subscriber);
        if (!work) return comparisonBusy(res);
        const result = await work;
        if (res.destroyed) return;
        if (!result || (key && !deps.liveGameBroker?.isTrustedDeviceGame(auth.userId, key))) {
          res.status(404).json({ error: { code: "not_found" } });
          return;
        }
        res.set("Cache-Control", "private, no-store").json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  // Identity / MMR diagnostics for one of the caller's OWN opponents —
  // "why is the Pulse ID or MMR missing?". Read-only, no SC2Pulse
  // traffic. Scoped to ``auth.userId`` so a user only ever sees their
  // own opponent rows (the admin variant under /admin can target any
  // user). Mounted before ``/:pulseId`` would also match — Express
  // routes the more specific ``/:pulseId/diagnostics`` first because it
  // has more path segments.
  router.get("/opponents/:pulseId/diagnostics", async (req, res, next) => {
    try {
      const auth = req.auth;
      if (!auth) throw new Error("auth_required");
      const result = await deps.opponents.diagnoseIdentity(
        auth.userId,
        String(req.params.pulseId),
      );
      if (!result) {
        res.status(404).json({ error: { code: "not_found" } });
        return;
      }
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // Force a fresh SC2Pulse resolve + MMR refetch for one of the
  // caller's own opponents, bypassing the throttle windows.
  router.post("/opponents/:pulseId/retry-pulse", async (req, res, next) => {
    try {
      const auth = req.auth;
      if (!auth) throw new Error("auth_required");
      const result = await deps.opponents.retryPulseResolution(
        auth.userId,
        String(req.params.pulseId),
      );
      if (!result) {
        res.status(404).json({ error: { code: "not_found" } });
        return;
      }
      res.status(202).json(result);
    } catch (err) {
      next(err);
    }
  });

  // Per-race SC2Pulse 1v1 MMR breakdown for one of the caller's own
  // opponents (live SC2Pulse fetch, cached). Powers the opponent
  // deep-dive's per-race table + the Top-MMR / race-you-faced-most
  // headline toggle.
  router.get("/opponents/:pulseId/pulse-races", async (req, res, next) => {
    try {
      const auth = req.auth;
      if (!auth) throw new Error("auth_required");
      const result = await deps.opponents.getPulseRaceBreakdown(
        auth.userId,
        String(req.params.pulseId),
      );
      if (!result) {
        res.status(404).json({ error: { code: "not_found" } });
        return;
      }
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // SC2Pulse ladder context for the dossier's "Ladder context" card:
  // league/tier + percentile, season record, peak MMR, 90-day rating
  // history, pro identity + linked accounts. One cached upstream call
  // per opponent (PulseOpponentIntelService). ``intel: null`` (200)
  // means the opponent's character id hasn't resolved yet — the card
  // renders nothing; 404 is reserved for "not your opponent". A barcode
  // without an approved identity gets only what its account record shows.
  router.get("/opponents/:pulseId/pulse-intel", async (req, res, next) => {
    try {
      const auth = req.auth;
      if (!auth) throw new Error("auth_required");
      if (!deps.pulseIntel || !deps.resolveLadderIdentity) {
        res.json({ intel: null });
        return;
      }
      const pulseId = String(req.params.pulseId);
      const identity = await deps.resolveLadderIdentity(auth.userId, pulseId);
      if (!identity) {
        res.status(404).json({ error: { code: "not_found" } });
        return;
      }
      const intel = identity.pulseCharacterId
        ? await deps.pulseIntel.getIntel(identity.pulseCharacterId)
        : null;
      const isUnnamed = !identity.confirmed && isBarcodeName(identity.replayName);
      res.json({ intel: intel && isUnnamed
        ? await withoutUncheckedAccount(intel, () => deps.accountRecords?.recordFor(auth.userId, pulseId))
        : intel });
    } catch (err) {
      next(err);
    }
  });

  // SC2Pulse "same player" linkage for ALL of the caller's resolved
  // opponents in one call: character id → {accountId, proId,
  // proNickname}. The Opponents tab uses it to merge rows that
  // SC2Pulse says are the same human (same Battle.net account, or the
  // same community-verified player across accounts) into one grouped
  // row. Served from the shared linkage cache with a bounded upstream
  // budget per call; ``partial: true`` means some ids are still
  // unresolved and a later call will fill them. Registered before
  // ``/:pulseId`` so the literal segment wins the match.
  router.get("/opponents/pulse-links", async (req, res, next) => {
    try {
      const auth = req.auth;
      if (!auth) throw new Error("auth_required");
      if (!deps.pulseLinks || !deps.listPulseCharacterIds) {
        res.json({ links: {}, partial: false });
        return;
      }
      const ids = await deps.listPulseCharacterIds(auth.userId);
      const { links, partial } = await deps.pulseLinks.getLinks(ids);
      res.json({ links: Object.fromEntries(links), partial });
    } catch (err) {
      next(err);
    }
  });

  // Complete, metadata-only replay history for one opponent. Kept separate
  // from the capped brief and its explicit analysis: this feed pages every
  // matching row without touching the detail store. A bounded timing-sample
  // selection uses the same owner, identity and analyzer-filter query.
  router.get("/opponents/:pulseId/games", async (req, res, next) => {
    try {
      const auth = req.auth;
      if (!auth) throw new Error("auth_required");
      const result = await deps.opponents.listGames(
        auth.userId,
        String(req.params.pulseId),
        {
          filters: parseFilters(req.query),
          mergeLinked: req.query.mergeLinked === "1",
          limit: parseLimit(req.query.limit),
          cursor: parseCursor(req.query.cursor),
          result: req.query.result,
          analysisGameIds: parseAnalysisGameIds(req.query.analysisGameIds),
        },
      );
      if (!result) {
        res.status(404).json({ error: { code: "not_found" } });
        return;
      }
      res.set("Cache-Control", "private, no-store").json(result);
    } catch (err) {
      next(err);
    }
  });

  registerOpponentNoteRead(router, deps);
  router.put("/opponents/:pulseId/notes", async (req, res, next) => {
    try {
      const auth = req.auth;
      if (!auth) throw new Error("auth_required");
      const errors = validateNotesBody(req.body);
      if (errors.length > 0) {
        res.status(400).json({ error: { code: "bad_request", details: errors } });
        return;
      }
      const result = await deps.opponents.updateNotes(
        auth.userId,
        String(req.params.pulseId),
        req.body,
      );
      if (!result) {
        res.status(404).json({ error: { code: "not_found" } });
        return;
      }

      if (
        deps.overlayLive
        && typeof deps.overlayLive.invalidateEnrichmentForOpponent === "function"
      ) {
        try {
          deps.overlayLive.invalidateEnrichmentForOpponent(
            auth.userId,
            result.opponentName,
            result.pulseCharacterId,
          );
        } catch (err) {
          if (req.log && typeof req.log.warn === "function") {
            req.log.warn(
              { err, userId: auth.userId, pulseId: req.params.pulseId },
              "overlay_enrichment_invalidate_failed",
            );
          }
        }
      }

      res.set("Cache-Control", "private, no-store").json({ notes: result.notes, notesReadAloud: result.notesReadAloud, note: result.note });
    } catch (err) {
      next(err);
    }
  });

  router.get("/opponents/:pulseId/analysis", async (req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    try {
      const auth = req.auth;
      if (!auth) throw new Error("auth_required");
      const analysis = await deps.opponents.getAnalysis(auth.userId, String(req.params.pulseId), {
        filters: parseFilters(req.query),
        mergeLinked: req.query.mergeLinked === "1",
        includeProfile: req.query.includeProfile === "1",
      });
      if (!analysis) {
        res.status(404).json({ error: { code: "not_found" } });
        return;
      }
      res.set("Cache-Control", "private, no-store").json(analysis);
    } catch (err) {
      next(err);
    }
  });

  router.get("/opponents/:pulseId", async (req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    try {
      const auth = req.auth;
      if (!auth) throw new Error("auth_required");
      // Apply the same analyzer scope that produced the opponents list to
      // the profile behind it. Date bounds remain special for the
      // recency-oriented panels, but game classification (ladder/custom
      // and 1v1/team) must never expand again after drill-in.
      // ``mergeLinked=1`` folds every identity SC2Pulse links to the
      // same player into this one profile (the deep dive behind the
      // Opponents tab's grouped rows).
      const filters = parseFilters(req.query);
      const pulseId = String(req.params.pulseId);
      // ``communityAvailable``: whether the public k-anonymous profile at
      // /community/opponents/:pulseId exists, so the dossier links to it
      // only when it does. Cached in the community service and run in
      // parallel with the profile; a failure just hides the link.
      const [opp, communityAvailable] = await Promise.all([
        // Installed Companions still request this original URL. Their
        // trusted device-auth identity keeps the rich contract while the
        // Clerk web dossier opts into bounded analysis through /analysis.
        auth.source === "device"
          ? deps.opponents.getAnalysis(auth.userId, pulseId, {
            filters, mergeLinked: req.query.mergeLinked === "1", includeProfile: true,
          })
          : deps.opponents.get(auth.userId, pulseId, {
            filters, mergeLinked: req.query.mergeLinked === "1",
          }),
        deps.community
          ? deps.community.opponentProfileAvailable(pulseId).catch(() => false)
          : Promise.resolve(false),
      ]);
      if (!opp) {
        res.status(404).json({ error: { code: "not_found" } });
        return;
      }
      res.set("Cache-Control", "private, no-store").json({ ...opp, communityAvailable });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

/**
 * One account's own note, for the quick-note popovers (game header). 404 when
 * the opponent is not the caller's.
 * @param {import('express').Router} router
 * @param {{opponents: import('../services/types').OpponentsService}} deps
 */
function registerOpponentNoteRead(router, deps) {
  router.get("/opponents/:pulseId/notes", async (req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    try {
      const auth = req.auth;
      if (!auth) throw new Error("auth_required");
      const result = typeof deps.opponents.getNote === "function"
        ? await deps.opponents.getNote(auth.userId, String(req.params.pulseId))
        : null;
      if (!result) {
        res.status(404).json({ error: { code: "not_found" } });
        return;
      }
      res.json(result);
    } catch (err) {
      next(err);
    }
  });
}

/** @param {unknown} raw @returns {string[]} */
function validateNotesBody(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return ["body must be an object"];
  }
  const body = /** @type {Record<string, unknown>} */ (raw);
  const errors = [];
  if (typeof body.notes !== "string") {
    errors.push("notes must be a string");
  } else if (body.notes.length > LIMITS.OPPONENT_NOTES_MAX_LENGTH) {
    errors.push(
      `notes must contain at most ${LIMITS.OPPONENT_NOTES_MAX_LENGTH} characters`,
    );
  }
  if (body.preserveReadAloud === true) {
    if (Object.keys(body).some(key => !NOTE_FIELDS_PRESERVE.has(key))) errors.push("preserveReadAloud accepts only notes, tags, visibility, scope and pinned");
  } else if (body.preserveReadAloud !== undefined || typeof body.notesReadAloud !== "boolean") {
    errors.push("notesReadAloud must be a boolean, or use preserveReadAloud: true");
  }
  if (body.tags !== undefined) {
    const tags = normalizeTags(body.tags);
    if (tags.error !== undefined) errors.push(tags.error);
  }
  if (body.visibility !== undefined && !VISIBILITIES.includes(/** @type {string} */ (body.visibility))) {
    errors.push("visibility must be stream or private");
  }
  if (body.scope !== undefined && !SCOPES.includes(/** @type {string} */ (body.scope))) {
    errors.push("scope must be account or player");
  }
  if (body.pinned !== undefined && typeof body.pinned !== "boolean") errors.push("pinned must be a boolean");
  return errors;
}

/** The text-only (preserve read-aloud) body: text plus the optional note fields. */
const NOTE_FIELDS_PRESERVE = new Set(["notes", "preserveReadAloud", "tags", "visibility", "scope", "pinned"]);

/** @param {unknown} raw @returns {number|undefined} */
function parseLimit(raw) {
  if (raw === undefined) return undefined;
  const n = Number.parseInt(String(raw), 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** @param {unknown} raw @returns {Date|undefined} */
function parseDate(raw) {
  if (!raw || typeof raw !== "string") return undefined;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

/** @param {unknown} raw @returns {string|undefined} */
function parseCursor(raw) {
  if (raw === undefined) return undefined;
  if (typeof raw === "string") return raw;
  const err = /** @type {Error & {status: number, code: string}} */ (
    new Error("cursor must be a string")
  );
  err.status = 400;
  err.code = "bad_request";
  throw err;
}

module.exports = { buildOpponentsRouter, validateNotesBody };
