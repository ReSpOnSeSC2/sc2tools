"use strict";
const { referenceBuildOrderMongoExpression } = require("./referenceBuildOrderSnapshot");

const { STATS_GAME_MATCH } = require("../util/gameVisibility");
const { markAllFingerprintRaces } = require("./fingerprintChanges");

const crypto = require("crypto");
const { COLLECTIONS } = require("../config/constants");
const { stampVersion } = require("../db/schemaVersioning");
const { deliverNotification } = require("./notificationDelivery");
const {
  cleanText,
  cleanDisplayName,
  containsBlockedTerm,
} = require("../util/contentFilter");
const {
  publicBuildSnapshot,
  publicBuildMongoExpression,
  boundedPublicString,
  matchupFromRaces,
} = require("./communityBuildSnapshot");
const { communitySitemap } = require("./communitySitemap");
const { quickSearchCommunityBuilds } = require("./communityQuickSearch");
const { communityListFilter } = require("./communityListFilters");
const { CommunityOpponentCache } = require("./communityOpponentCache");
const { listOwnerBuilds } = require("./communityOwnerBuilds");
const {
  AuthorRecords,
  communityVersions,
  publicationMutation,
  publicationVersion,
  recordCommunitySave,
} = require("./communityTrust");
const {
  DETECTOR_OPP_SLUG_EXPR,
  DETECTOR_SLUG_EXPR,
  OPP_INTENT_LABEL_PROJECTION,
  opponentDetectorView,
} = require("./buildIntentShape");

const K_ANONYMITY_THRESHOLD = 5;

// Public opponent aggregates load at most this many game rows. The
// endpoint is unauthenticated; without a cap, a celebrity opponent
// faced by thousands of users becomes an anonymous memory-exhaustion
// lever.
const AGGREGATE_OPPONENT_MAX_GAMES = 20000;
const PUBLIC_AUTHOR_BUILD_LIMIT = 100;

// The dossier asks "is this opponent's public profile live?" on every
// load. The answer only moves when another player's games land, so it
// is cached per process: an hour is fresh enough for a link, and the
// entry cap keeps memory flat on the single instance.
const OPPONENT_AVAILABILITY_TTL_MS = 60 * 60 * 1000;
const OPPONENT_AVAILABILITY_MAX_ENTRIES = 5000;

/**
 * Match current rows plus legacy publications that stored the private slug
 * only inside build.
 * @param {string} userId
 * @param {string} sourceSlug
 */
function privateSourceFilter(userId, sourceSlug) {
  return {
    ownerUserId: userId,
    $or: [
      { sourceSlug },
      { sourceSlug: { $exists: false }, "build.slug": sourceSlug },
    ],
  };
}

/**
 * Compare-and-set filter for one authoritative publication revision.
 * `removed` historically defaulted to absent/false, so live rows use `$ne`.
 *
 * @param {string} userId
 * @param {string} sourceSlug
 * @param {Record<string, any>} row
 */
function publicationStateFilter(userId, sourceSlug, row) {
  /** @type {Record<string, any>} */
  const filter = row._id
    ? { _id: row._id }
    : privateSourceFilter(userId, sourceSlug);
  filter.removed = row.removed === true ? true : { $ne: true };
  filter.publicationRevision =
    typeof row.publicationRevision === "string"
      ? row.publicationRevision
      : { $exists: false };
  filter.publicationSequence = Number.isFinite(row.publicationSequence)
    ? Number(row.publicationSequence)
    : { $exists: false };
  return filter;
}

/**
 * @param {Record<string, any>} publicRow
 * @param {Record<string, any>|null} privateBuild
 */
function privateBuildMirrors(publicRow, privateBuild) {
  if (!privateBuild) return true;
  const expectedPublic = publicRow.removed !== true;
  if (!!privateBuild.isPublic !== expectedPublic) return false;
  if (Number.isFinite(publicRow.publicationSequence)) {
    return (
      privateBuild._communityPublicationSequence ===
      Number(publicRow.publicationSequence)
    );
  }
  if (typeof publicRow.publicationRevision === "string") {
    return (
      privateBuild._communityPublicationRevision ===
      publicRow.publicationRevision
    );
  }
  return !Number.isFinite(privateBuild._communityPublicationSequence);
}

/**
 * Outer projection used for every public listing/detail of a community
 * build. Centralised so list/detail/author-aggregate stay in sync —
 * anything new added to a build doc is automatically excluded from
 * public responses unless explicitly opted in here.
 */
const PUBLIC_OUTER_PROJECTION = Object.freeze({
  _id: 0,
  slug: 1,
  ownerUserId: 1,
  title: 1,
  description: 1,
  matchup: 1,
  authorName: 1,
  votes: 1,
  publishedAt: 1,
  updatedAt: 1,
  // Trust signals (services/communityTrust.js). ``showAuthorRecord`` only
  // decides whether the author's record is attached; it is never output.
  saves: 1,
  version: 1,
  contentUpdatedAt: 1,
  showAuthorRecord: 1,
});

// Aggregations cannot rely on a later dotted projection when an earlier
// `$group` would already push the complete legacy build into an in-process
// result. Construct and slice the safe nested object at that boundary.
const PUBLIC_AGGREGATE_PROJECTION = Object.freeze({
  ...PUBLIC_OUTER_PROJECTION,
  build: publicBuildMongoExpression("$build"),
});

// Compute the featured build's vote totals in Mongo without fetching voters.
const PUBLIC_AUTHOR_VOTE_COUNTS = {
  $cond: [
    { $and: [{ $isArray: "$upvotes" }, { $isArray: "$downvotes" }] },
    { upvotes: { $size: "$upvotes" }, downvotes: { $size: "$downvotes" } },
    null,
  ],
};

// Publish reads only fields that can enter the public snapshot. A historical
// private doc may contain a multi-megabyte unknown child; never fetch that
// object wholesale merely to publish a handful of known leaves.
const PRIVATE_BUILD_PUBLICATION_PROJECTION = Object.freeze({
  _id: 0,
  ...publicBuildMongoExpression("$$ROOT"),
  buildOrder: referenceBuildOrderMongoExpression("$buildOrder"),
  isPublic: 1,
});

/**
 * Read-time public serializer for a community-build document.
 *
 * Community rows created by older releases may contain a full private build
 * under `build`. Mongo constructs only bounded safe leaves, then this final
 * serializer applies the same allowlist used at publish time. Returning a raw
 * row would preserve legacy `notes`, `sourceGameId`, `userId`, and the private
 * source `build.slug`.
 *
 * Keep the outer allowlist explicit as well. That makes the serializer the
 * final public boundary even if a future query accidentally fetches more
 * fields than PUBLIC_AGGREGATE_PROJECTION.
 *
 * @param {Record<string, any>} row
 * @returns {Record<string, any>}
 */
function publicCommunityBuildSnapshot(row) {
  /** @type {Record<string, any>} */
  const out = {};
  copyOuterString(out, "slug", row.slug, 80);
  copyOuterString(out, "title", row.title, 200);
  copyOuterString(out, "description", row.description, 4000);
  copyOuterString(out, "matchup", row.matchup, 16);
  copyOuterString(out, "authorName", row.authorName, 80);
  // Anonymous must mean unlinkable through this public API. The stable owner
  // id is needed only for a named author's profile link; exposing it on an
  // anonymous row lets viewers join that row to any later named publication.
  if (typeof out.authorName === "string" && out.authorName.trim()) {
    copyOuterString(out, "ownerUserId", row.ownerUserId, 200);
  }
  if (typeof row.votes === "number" && Number.isFinite(row.votes)) {
    out.votes = row.votes;
  }
  out.saves = typeof row.saves === "number" && Number.isFinite(row.saves) ? Math.max(0, Math.floor(row.saves)) : 0;
  out.version = publicationVersion(row);
  copyPublicDate(out, "publishedAt", row.publishedAt);
  copyPublicDate(out, "updatedAt", row.updatedAt);
  copyPublicDate(out, "contentUpdatedAt", row.contentUpdatedAt || row.publishedAt);
  if (row.build !== undefined) {
    out.build = publicBuildSnapshot(row.build);
  }
  return out;
}

/** @param {Record<string, any>} out @param {string} key @param {unknown} value @param {number} max */
function copyOuterString(out, key, value, max) {
  const safe = boundedPublicString(value, max);
  if (safe !== undefined) out[key] = safe;
}

/** @param {Record<string, any>} out @param {string} key @param {unknown} value */
function copyPublicDate(out, key, value) {
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    out[key] = new Date(value.getTime());
  } else {
    const safe = boundedPublicString(value, 40);
    if (safe !== undefined) out[key] = safe;
  }
}

/**
 * @param {Record<string, number>} counts
 * @param {number} total
 * @param {number} threshold — minimum share to qualify as dominant
 * @returns {string | null}
 */
function pickDominant(counts, total, threshold) {
  let best = "";
  let bestN = 0;
  for (const [k, n] of Object.entries(counts)) {
    if (n > bestN) {
      best = k;
      bestN = n;
    }
  }
  if (!best || total === 0) return null;
  return bestN / total >= threshold ? best : null;
}

/**
 * @param {Record<string, number>} counts
 * @returns {string | null}
 */
function pickTop(counts) {
  let best = "";
  let bestN = 0;
  for (const [k, n] of Object.entries(counts)) {
    if (n > bestN) {
      best = k;
      bestN = n;
    }
  }
  return best || null;
}

/**
 * Community service.
 *
 * Two public-read entities:
 *   1. communityBuilds — user-published custom builds, slug-addressed,
 *      voted on, reportable.
 *   2. aggregated opponent profiles — derived from `games` across all
 *      users. K-anonymity gated: we only surface a row if at least
 *      K_ANONYMITY_THRESHOLD distinct users have faced that pulseId.
 *
 * Plus a moderation queue: communityReports holds user-flag records
 * resolved by an admin via the Clerk role check.
 */
/**
 * @typedef {{
 *   exists: (targetId: string) => Promise<boolean>,
 *   onReported: (targetId: string, distinctOpenReporters: number) => Promise<void>,
 *   remove: (targetId: string, adminUserId: string, note: string) => Promise<void>,
 *   restore: (targetId: string) => Promise<void>,
 *   describe: (targetIds: string[]) => Promise<Map<string, {title: string, snippet: string, href: string, hidden: boolean, status: string}>>,
 * }} ReportTargetHandlers
 */

class CommunityService {
  /**
   * @param {import('../db/connect').DbContext} db
   * @param {{slugSecret?: Buffer|string, now?: () => number, notifications?: import('./notifications').NotificationsService,
   * onPublicChanged?:()=>void}} [opts]
   */
  constructor(db, opts = {}) {
    this.db = db;
    this.slugSecret = opts.slugSecret || null;
    this.notifications = opts.notifications || null;
    /**
     * Report targets owned by OTHER services (the Replay Review
     * Exchange registers ``review_request`` / ``review_comment``), so
     * every surface shares this one moderation queue.
     *
     * @type {Map<string, ReportTargetHandlers>}
     */
    this.reportTargets = new Map();
    /**
     * pulseId → whether its public opponent profile meets the
     * k-anonymity floor, with the time the answer expires.
     *
     * @type {Map<string, {available: boolean, expiresAt: number}>}
     */
    this.opponentAvailability = new Map();
    this.availabilityRevision = 0;
    /** @type {() => number} */
    this.now = typeof opts.now === "function" ? opts.now : Date.now;
    this.opponentAggregates = new CommunityOpponentCache({ now: this.now });
    this.onPublicChanged = opts.onPublicChanged || null;
    this.authorRecords = new AuthorRecords(
      (owner, publicSlugs) => this.listOwnerReplayStats(owner, { publicSlugs }),
      { now: this.now },
    );
  }

  /**
   * Public rows with the author's record attached where the author opted
   * in ("Show my record with this build publicly"; off by default).
   * @param {Array<Record<string, any>>} rows raw rows (PUBLIC_AGGREGATE_PROJECTION)
   */
  async _withAuthorRecords(rows) {
    const records = await this.authorRecords.forRows(rows);
    return rows.map((row) => {
      const out = publicCommunityBuildSnapshot(row);
      const record = records.get(String(row.slug));
      if (record) out.authorRecord = record;
      return out;
    });
  }

  /**
   * "Save to my library" by another account: counts once per account.
   * @param {string} userId @param {string} slug
   */
  async recordSave(userId, slug) {
    const counted = await recordCommunitySave(this.db, userId, slug, new Date(this.now()));
    if (counted) this.notifyPublicChanged();
    return counted;
  }

  /** @param {string[]} slugs */
  async versions(slugs) {
    return communityVersions(this.db, slugs);
  }

  /** Advisory, after a public mutation commits. No secret or private ID is sent. */
  notifyPublicChanged() { try { this.onPublicChanged?.(); } catch { /* Committed state remains authoritative. */ } }
  /** A driver error can follow a committed write. Invalidate before any
   * verification read, including when that read also fails.
   * @template T @param {()=>Promise<T>} operation @returns {Promise<T>} */
  async attemptPublicWrite(operation) {
    try { return await operation(); } catch (error) { this.notifyPublicChanged(); throw error; }
  }

  /**
   * @param {string} kind
   * @param {ReportTargetHandlers} handlers
   */
  registerReportTarget(kind, handlers) {
    if (kind === "build" || kind === "opponent") throw new Error(`report target ${kind} is built in`);
    this.reportTargets.set(kind, handlers);
  }

  // ── Builds ──────────────────────────────────────────────────────

  /**
   * Publish (or re-publish) a custom build to the community. Keyed on
   * (ownerUserId, sourceSlug) so it's idempotent per private build —
   * re-publishing updates the public copy in place.
   *
   * Re-publish preserves everything the public has already interacted
   * with: the public ``slug`` (stable shareable URL), the ``votes``
   * tally, and the original ``publishedAt`` date. Only the snapshot and
   * any author-supplied metadata change. (The previous implementation
   * regenerated the slug and reset votes to 0 on every save, which broke
   * shared links and wiped vote counts whenever an author edited a
   * build they'd already published.)
   *
   * The published ``build`` is a sanitised snapshot: private fields
   * (personal notes, source-replay id, internal ids, the owner's
   * userId) are stripped via {@link publicBuildSnapshot} so the public
   * copy honours the "personal notes / source replays stay private"
   * promise shown at publish time.
   *
   * @param {string} userId
   * @param {string} userSlug — the private build's slug
   * @param {{
   *   title?: string,
   *   description?: string,
   *   authorName?: string,
   *   publishAnonymously?: boolean,
   *   showRecord?: boolean,
   * }} meta ``showRecord``: show the author's record with the build
   *   (off by default; omitted keeps the current choice)
   * @returns {Promise<{slug: string, created: boolean, mirrorPending?: boolean, version?: number}>}
   */
  async publish(userId, userSlug, meta) {
    const showRecord = typeof (meta && meta.showRecord) === "boolean" ? !!meta.showRecord : undefined;
    // Content hygiene on everything that renders publicly. Blocked
    // terms reject outright; names/links are silently cleaned.
    const hasAuthorName = Object.prototype.hasOwnProperty.call(
      meta || {},
      "authorName",
    );
    const hasDescription = Object.prototype.hasOwnProperty.call(
      meta || {},
      "description",
    );
    const hasAnonymousChoice =
      typeof (meta && meta.publishAnonymously) === "boolean";
    meta = {
      title: cleanText(meta.title || ""),
      description: hasDescription
        ? cleanText(meta.description || "", { multiline: true })
        : undefined,
      authorName: hasAuthorName
        ? cleanDisplayName(meta.authorName || "")
        : undefined,
      publishAnonymously: hasAnonymousChoice
        ? !!meta.publishAnonymously
        : undefined,
    };
    for (const [field, value] of Object.entries(meta)) {
      if (typeof value !== "string") continue;
      if (containsBlockedTerm(value)) {
        const err = new Error(`content_rejected: ${field}`);
        /** @type {any} */ (err).status = 400;
        throw err;
      }
    }
    const priv = await this.db.customBuilds.aggregate([
      {
        $match: {
          userId,
          slug: userSlug,
          deletedAt: { $exists: false },
        },
      },
      { $limit: 1 },
      { $project: PRIVATE_BUILD_PUBLICATION_PROJECTION },
    ]).next();
    if (!priv) {
      const err = new Error("build_not_found");
      /** @type {any} */ (err).status = 404;
      throw err;
    }
    const sourceFilter = privateSourceFilter(userId, userSlug);
    let existing = await this.db.communityBuilds.findOne(sourceFilter, {
      sort: { removed: 1, votes: -1, publishedAt: 1, updatedAt: -1 },
    });
    const now = new Date();
    // Preserve the public slug across re-publishes so shared links keep
    // working; only mint a new one for a first-time publish.
    let slug = existing
      ? existing.slug
      : await this._uniqueSlug(userId, userSlug);
    const title =
      meta.title || (existing && existing.title) || priv.name || userSlug;
    // Only overwrite description / authorName when the caller actually
    // supplied a value, so the lightweight "Share with community" toggle
    // (which sends neither) never wipes metadata the author entered
    // through the richer publish dialog.
    const description = hasDescription
      ? meta.description || ""
      : (existing && existing.description) || "";
    // Identity is tri-state rather than truthy/falsy:
    //   * a new publication defaults to the owner's profile name;
    //   * explicit publishAnonymously=true is the only way a new row is
    //     anonymous;
    //   * an update that omits identity preserves the existing choice,
    //     including legacy anonymous rows. This avoids silently outing an
    //     author merely because they edited their build.
    const existingAuthorName = cleanDisplayName(
      (existing && existing.authorName) || "",
    );
    const existingAnonymous = existing
      ? typeof existing.publishAnonymously === "boolean"
        ? existing.publishAnonymously
        : !existingAuthorName
      : false;
    const publishAnonymously = hasAnonymousChoice
      ? !!meta.publishAnonymously
      : meta.authorName
        ? false
        : existing
          ? existingAnonymous
          : false;
    let authorName = "";
    if (!publishAnonymously) {
      authorName =
        meta.authorName ||
        (existing && !existingAnonymous ? existingAuthorName : "") ||
        (await this._defaultAuthorName(userId));
      if (!authorName) {
        const err = new Error("public_author_name_required");
        /** @type {any} */ (err).status = 400;
        /** @type {any} */ (err).code = "public_author_name_required";
        throw err;
      }
      if (containsBlockedTerm(authorName)) {
        const err = new Error("content_rejected: authorName");
        /** @type {any} */ (err).status = 400;
        throw err;
      }
    }
    /** @type {Record<string, any>} */
    const doc = {
      slug,
      ownerUserId: userId,
      sourceSlug: userSlug,
      title,
      description,
      authorName,
      publishAnonymously,
      matchup: priv.matchup || matchupFromRaces(priv.race, priv.vsRace),
      build: publicBuildSnapshot(priv),
      updatedAt: now,
      removed: false,
      publicationRevision: crypto.randomUUID(),
      privateMirrorPending: true,
    };
    stampVersion(doc, COLLECTIONS.COMMUNITY_BUILDS);
    const mutation = publicationMutation(existing, doc, { now, showRecord });
    const updatingExisting = !!existing;
    let created = false;
    try {
      const result = await this.attemptPublicWrite(() => this.db.communityBuilds.updateOne(
        existing ? { _id: existing._id } : { ownerUserId: userId, sourceSlug: userSlug },
        mutation,
        { upsert: true },
      ));
      created = result.upsertedCount > 0;
    } catch (error) {
      // Retryable/network errors can be reported after Mongo has committed.
      // Verify this request's opaque revision before telling the client that
      // publishing failed or attempting any compensation.
      const committed = await this.db.communityBuilds.findOne({
        ...sourceFilter,
        publicationRevision: doc.publicationRevision,
      });
      if (committed && typeof committed.slug === "string") {
        existing = committed;
        slug = committed.slug;
        created = !updatingExisting;
      } else {
      // Two first publishes reserve the same deterministic public slug. The
      // existing unique slug index serializes them: refetch the winner and
      // apply this request as an update instead of creating a second source row.
      if (
        !error ||
        typeof error !== "object" ||
        /** @type {any} */ (error).code !== 11000 ||
        existing
      ) {
        throw error;
      }
      const winner = await this.db.communityBuilds.findOne(sourceFilter, {
        sort: { removed: 1, votes: -1, publishedAt: 1, updatedAt: -1 },
      });
      if (!winner || typeof winner.slug !== "string") throw error;
      existing = winner;
      slug = winner.slug;
      doc.slug = winner.slug;
      try {
        await this.attemptPublicWrite(() => this.db.communityBuilds.updateOne(
          { _id: winner._id },
          { $set: doc, $inc: { publicationSequence: 1 } },
        ));
      } catch (retryError) {
        const retryCommitted = await this.db.communityBuilds.findOne({
          _id: winner._id,
          publicationRevision: doc.publicationRevision,
        });
        if (!retryCommitted) throw retryError;
      }
      }
    }
    this.notifyPublicChanged();
    // Mirror published state onto the private doc so the "Published"
    // badge + the editor's share toggle reflect reality across every
    // publish entry point (this dialog, the save-time toggle, forks).
    const mirrored = await this._mirrorPrivatePublicationState(
      userId,
      userSlug,
      true,
      { authorName, publishAnonymously },
    );
    // Once the public write is acknowledged, Community is the source of truth.
    // Never report "publish failed/private" merely because its private badge
    // mirror needs repair; that would be a dangerous visibility lie.
    return {
      slug,
      created,
      version: typeof doc.version === "number" ? doc.version : publicationVersion(existing),
      ...(mirrored ? {} : { mirrorPending: true }),
    };
  }

  /**
   * Owner-only publication settings for a private source build. Public
   * serializers deliberately omit this state; the editor needs it to render
   * the current choice accurately without exposing or changing a legacy
   * anonymous publication.
   *
   * @param {string} userId
   * @param {string} sourceSlug
   * @returns {Promise<{
   *   published: boolean,
   *   publicSlug: string|null,
   *   authorName: string,
   *   publishAnonymously: boolean,
   *   showAuthorRecord: boolean,
   *   mirrorPending: boolean,
   * }>}
   */
  async getOwnerPublicationSettings(userId, sourceSlug) {
    const [row, defaultAuthorName] = await Promise.all([
      this.db.communityBuilds.findOne(
        privateSourceFilter(userId, sourceSlug),
        {
          sort: { removed: 1, votes: -1, publishedAt: 1, updatedAt: -1 },
          projection: {
            _id: 0,
            slug: 1,
            authorName: 1,
            publishAnonymously: 1,
            removed: 1,
            privateMirrorPending: 1,
            publicationRevision: 1,
            publicationSequence: 1,
            showAuthorRecord: 1,
          },
        },
      ),
      this._defaultAuthorName(userId),
    ]);
    const savedAuthorName = cleanDisplayName((row && row.authorName) || "");
    // Missing mode on an old row is inferred conservatively: blank meant
    // anonymous under the historical contract, so never deanonymise it.
    const publishAnonymously = row
      ? typeof row.publishAnonymously === "boolean"
        ? row.publishAnonymously
        : !savedAuthorName
      : false;
    let mirrorPending = !!(row && row.privateMirrorPending);
    if (row && mirrorPending) {
      mirrorPending = !(await this._mirrorPrivatePublicationState(
        userId,
        sourceSlug,
        row.removed !== true,
        {
          authorName: savedAuthorName,
          publishAnonymously,
        },
      ));
    }
    return {
      published: !!row && row.removed !== true,
      publicSlug: row && typeof row.slug === "string" ? row.slug : null,
      // Return the safe account fallback even for an anonymous row so the
      // owner can uncheck the opt-in and immediately see who will be shown.
      authorName: savedAuthorName || defaultAuthorName,
      publishAnonymously,
      showAuthorRecord: !!row && row.showAuthorRecord === true,
      mirrorPending,
    };
  }

  /**
   * Resolve the account identity used for named-by-default publishing.
   * Profile display name wins; BattleTag (without its discriminator) is the
   * fallback. No internal user id or Clerk id is ever turned into a public
   * name.
   *
   * @private
   * @param {string} userId
   * @returns {Promise<string>}
   */
  async _defaultAuthorName(userId) {
    const profile = await this.db.users.findOne(
      { userId },
      { projection: { _id: 0, displayName: 1, battleTag: 1 } },
    );
    const displayName = cleanDisplayName(
      profile && typeof profile.displayName === "string"
        ? profile.displayName
        : "",
    );
    if (displayName) return displayName;
    const battleTag =
      profile && typeof profile.battleTag === "string"
        ? profile.battleTag.split("#")[0]
        : "";
    return cleanDisplayName(battleTag);
  }

  /**
   * Unpublish by the PRIVATE build slug (sourceSlug). Used by the
   * save-time "Share with community" toggle when an author flips
   * sharing back off — the editor knows only the private slug, not the
   * public one. Soft-removes the public copy; the doc (with its slug +
   * votes) is retained so re-publishing later restores the same
   * listing. No-op when the build was never published.
   *
   * @param {string} userId
   * @param {string} sourceSlug
   * @returns {Promise<{removed: boolean, mirrorPending: boolean}>}
   */
  async unpublishBySource(userId, sourceSlug) {
    const sourceFilter = privateSourceFilter(userId, sourceSlug);
    const publicationRevision = crypto.randomUUID();
    const mutation = {
        $set: {
          removed: true,
          removedAt: new Date(),
          removedBy: userId,
          removalReason: "owner_unpublish",
          publicationRevision,
          privateMirrorPending: true,
        },
        $inc: { publicationSequence: 1 },
      };
    let removed = false;
    try {
      const res = await this.attemptPublicWrite(() => this.db.communityBuilds.updateMany(
        { ...sourceFilter, removed: { $ne: true } },
        mutation,
      ));
      removed = res.matchedCount > 0;
    } catch (error) {
      const active = await this.db.communityBuilds.findOne({
        ...sourceFilter,
        removed: { $ne: true },
      });
      if (active) throw error;
      removed = !!(await this.db.communityBuilds.findOne({
        ...sourceFilter,
        publicationRevision,
      }));
    }
    if (removed) this.notifyPublicChanged();
    // Keep the private doc's badge in sync even when nothing was live to
    // remove — the author's intent is "not shared".
    const mirrored = await this._mirrorPrivatePublicationState(
      userId,
      sourceSlug,
      false,
    );
    return {
      removed,
      mirrorPending: !mirrored,
    };
  }

  /**
   * Set `isPublic` on the owner's private custom-build doc. Best-effort
   * mirror of community state; skips soft-deleted docs and never throws
   * on a missing build (the community write is the source of truth).
   *
   * @private
   * @param {string} userId
   * @param {string} sourceSlug
   * @param {boolean} isPublic
   * @param {{authorName: string, publishAnonymously: boolean}} [identity]
   * @param {string} [publicationRevision]
   * @param {number} [publicationSequence]
   */
  async _setPrivateIsPublic(
    userId,
    sourceSlug,
    isPublic,
    identity,
    publicationRevision,
    publicationSequence,
  ) {
    /** @type {Record<string, any>} */
    const set = { isPublic: !!isPublic, updatedAt: new Date() };
    if (identity) {
      set.communityAuthorName = identity.authorName;
      set.publishAnonymously = identity.publishAnonymously;
    }
    if (publicationRevision) {
      set._communityPublicationRevision = publicationRevision;
    }
    if (Number.isFinite(publicationSequence)) {
      set._communityPublicationSequence = publicationSequence;
    }
    /** @type {Record<string, any>} */
    const filter = { userId, slug: sourceSlug, deletedAt: { $exists: false } };
    // Never let a slow mirror from an older public mutation overwrite the
    // private badge written by a newer publish/unpublish request.
    if (Number.isFinite(publicationSequence)) {
      filter.$or = [
        { _communityPublicationSequence: { $exists: false } },
        { _communityPublicationSequence: { $lte: publicationSequence } },
      ];
    } else {
      filter._communityPublicationSequence = { $exists: false };
    }
    return this.db.customBuilds.updateOne(
      filter,
      { $set: set },
    );
  }

  /**
   * Best-effort, retrying mirror of authoritative Community visibility.
   * Failure is recorded internally for read repair and never changes the
   * already-committed public result returned to the client.
   *
   * @private
   * @param {string} userId
   * @param {string} sourceSlug
   * @param {boolean} isPublic
   * @param {{authorName: string, publishAnonymously: boolean}} [identity]
   */
  async _mirrorPrivatePublicationState(userId, sourceSlug, isPublic, identity) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const current = await this.db.communityBuilds.findOne(
          privateSourceFilter(userId, sourceSlug),
          {
            sort: { removed: 1, votes: -1, publishedAt: 1, updatedAt: -1 },
            projection: {
              _id: 1,
              removed: 1,
              authorName: 1,
              publishAnonymously: 1,
              publicationRevision: 1,
              publicationSequence: 1,
            },
          },
        );
        const currentPublic = current ? current.removed !== true : isPublic;
        const currentIdentity = current
          ? {
              authorName: cleanDisplayName(current.authorName || ""),
              publishAnonymously:
                typeof current.publishAnonymously === "boolean"
                  ? current.publishAnonymously
                  : !current.authorName,
            }
          : identity;
        const revision =
          current && typeof current.publicationRevision === "string"
            ? current.publicationRevision
            : undefined;
        const sequence =
          current && Number.isFinite(current.publicationSequence)
            ? Number(current.publicationSequence)
            : undefined;
        await this._setPrivateIsPublic(
          userId,
          sourceSlug,
          currentPublic,
          currentIdentity,
          revision,
          sequence,
        );
        const after = await this.db.communityBuilds.findOne(
          current
            ? { _id: current._id }
            : privateSourceFilter(userId, sourceSlug),
          {
            projection: {
              _id: 1,
              publicationRevision: 1,
              publicationSequence: 1,
              removed: 1,
            },
          },
        );
        const sameAuthoritativeState = current
          ? !!after &&
            after.publicationRevision === current.publicationRevision &&
            after.publicationSequence === current.publicationSequence &&
            after.removed === current.removed
          : !after;
        if (!sameAuthoritativeState) continue;
        if (!current) return true;
        const cleared = await this.db.communityBuilds.updateOne(
          publicationStateFilter(userId, sourceSlug, current),
          { $unset: { privateMirrorPending: "" } },
        );
        if (cleared.matchedCount > 0) return true;
      } catch {
        // One immediate retry handles a transient primary/network handoff.
      }
    }
    try {
      const current = await this.db.communityBuilds.findOne(
        privateSourceFilter(userId, sourceSlug),
        {
          sort: { removed: 1, votes: -1, publishedAt: 1, updatedAt: -1 },
          projection: {
            _id: 1,
            removed: 1,
            publicationRevision: 1,
            publicationSequence: 1,
          },
        },
      );
      if (!current) return false;
      const privateBuild = await this.db.customBuilds.findOne(
        { userId, slug: sourceSlug, deletedAt: { $exists: false } },
        {
          projection: {
            _id: 0,
            isPublic: 1,
            _communityPublicationRevision: 1,
            _communityPublicationSequence: 1,
          },
        },
      );
      if (privateBuildMirrors(current, privateBuild)) {
        const cleared = await this.db.communityBuilds.updateOne(
          publicationStateFilter(userId, sourceSlug, current),
          { $unset: { privateMirrorPending: "" } },
        );
        return cleared.matchedCount > 0;
      }
      const marked = await this.db.communityBuilds.updateOne(
        publicationStateFilter(userId, sourceSlug, current),
        { $set: { privateMirrorPending: true } },
      );
      if (marked.matchedCount === 0) return false;
      // A same-revision mirror may have completed between the private read
      // and marker write. Avoid leaving a false repair marker in that race.
      const afterPrivate = await this.db.customBuilds.findOne(
        { userId, slug: sourceSlug, deletedAt: { $exists: false } },
        {
          projection: {
            _id: 0,
            isPublic: 1,
            _communityPublicationRevision: 1,
            _communityPublicationSequence: 1,
          },
        },
      );
      if (privateBuildMirrors(current, afterPrivate)) {
        await this.db.communityBuilds.updateOne(
          publicationStateFilter(userId, sourceSlug, current),
          { $unset: { privateMirrorPending: "" } },
        );
        return true;
      }
    } catch {
      // Public state is still authoritative even if the repair marker fails.
    }
    return false;
  }

  /**
   * Reconcile the private badge from the authoritative Community row.
   * @param {string} userId
   * @param {string} sourceSlug
   */
  async reconcilePrivatePublicationState(userId, sourceSlug) {
    return this._mirrorPrivatePublicationState(userId, sourceSlug, false);
  }

  /**
   * Unpublish (soft) by setting removed=true. The owner OR an admin
   * can call this; admin path adds a moderation note in the report.
   *
   * Owner removals are deliberately idempotent: a second DELETE succeeds
   * without rewriting the original removal audit fields. Missing builds and
   * builds owned by somebody else both return the same 404 so this write
   * endpoint cannot be used to probe ownership. The private source build is
   * retained and only has its `isPublic` mirror switched off.
   *
   * @param {string} userId
   * @param {string} slug
   * @param {{adminUserId?: string, reason?: string}} [opts]
   * @returns {Promise<boolean>} true only when this call removed a live copy
   */
  async unpublish(userId, slug, opts = {}) {
    const lookupFilter = opts.adminUserId
      ? { slug }
      : { slug, ownerUserId: userId };
    const existing = await this.db.communityBuilds.findOne(lookupFilter, {
      projection: {
        _id: 1,
        ownerUserId: 1,
        sourceSlug: 1,
        "build.slug": 1,
        removed: 1,
      },
    });
    if (!existing) {
      const err = new Error("not_found");
      /** @type {any} */ (err).status = 404;
      throw err;
    }

    const sourceSlug = typeof existing.sourceSlug === "string"
      ? existing.sourceSlug
      : typeof existing.build?.slug === "string"
        ? existing.build.slug
        : "";

    let removed = false;
    if (existing.removed !== true) {
      const filter = !opts.adminUserId && sourceSlug
        ? {
            ownerUserId: existing.ownerUserId,
            removed: { $ne: true },
            $or: [
              { sourceSlug },
              { sourceSlug: { $exists: false }, "build.slug": sourceSlug },
            ],
          }
        : { _id: existing._id, removed: { $ne: true } };
      const publicationRevision = crypto.randomUUID();
      const mutation = {
        $set: {
          removed: true,
          removedAt: new Date(),
          removedBy: opts.adminUserId || userId,
          removalReason: opts.reason || "owner_unpublish",
          publicationRevision,
          privateMirrorPending: true,
        },
        $inc: { publicationSequence: 1 },
      };
      try {
        const res = await this.attemptPublicWrite(() => opts.adminUserId
          ? this.db.communityBuilds.updateOne(filter, mutation)
          : this.db.communityBuilds.updateMany(filter, mutation));
        removed = res.modifiedCount > 0;
      } catch (error) {
        const verificationFilter = !opts.adminUserId && sourceSlug
          ? privateSourceFilter(existing.ownerUserId, sourceSlug)
          : { _id: existing._id };
        const active = await this.db.communityBuilds.findOne({
          ...verificationFilter,
          removed: { $ne: true },
        });
        if (active) throw error;
        removed = true;
      }
    }

    if (removed) this.notifyPublicChanged();
    if (sourceSlug) {
      await this._mirrorPrivatePublicationState(
        existing.ownerUserId,
        sourceSlug,
        false,
      );
    }
    return removed;
  }

  /**
   * Public list — only non-removed builds, optionally filtered by
   * matchup or a free-text query. Sortable by top votes, newest, or
   * "controversial" (high engagement, near-50/50 vote split).
   *
   * `ownerUserId` is serialized only for rows carrying a public author name,
   * where it powers `/community/authors/:userId`. Anonymous rows omit it so
   * they cannot be joined to a later named publication by stable owner id.
   *
   * @param {{
   *   matchup?: string,
   *   race?: string,
   *   vsRace?: string,
   *   skill?: string,
   *   limit?: number,
   *   offset?: number,
   *   sort?: 'top' | 'new' | 'controversial' | 'updated' | 'saves',
   *   search?: string,
   * }} opts
   */
  async listPublic(opts = {}) {
    const filter = communityListFilter(opts);
    const limit = Math.min(opts.limit || 30, 100);
    const offset = Math.max(0, Number(opts.offset) || 0);
    const sortKey = opts.sort || "top";
    /** @type {Record<string, 1 | -1>} */
    let sort;
    switch (sortKey) {
      case "updated":
        sort = { updatedAt: -1, publishedAt: -1 };
        break;
      case "new":
        sort = { publishedAt: -1, votes: -1 };
        break;
      case "saves":
        sort = { saves: -1, votes: -1, publishedAt: -1 };
        break;
      case "controversial":
        // Controversial: lots of votes either way. We approximate by
        // ordering on the sum of upvotes + downvotes desc. The
        // pipeline path computes the sum field on the fly.
        return this._listControversial(filter, { limit, offset });
      case "top":
      default:
        sort = { votes: -1, publishedAt: -1 };
        break;
    }
    const rows = await this.db.communityBuilds.aggregate([
      { $match: filter },
      { $sort: sort },
      { $skip: offset },
      { $limit: limit + 1 }, // Fetch one extra to know whether more exist.
      { $project: PUBLIC_AGGREGATE_PROJECTION },
    ]).toArray();
    const hasMore = rows.length > limit;
    const items = await this._withAuthorRecords(rows.slice(0, limit));
    const total = await this.db.communityBuilds.countDocuments(filter);
    return { items, hasMore, total, offset, limit };
  }

  /**
   * Authenticated owner-only replay totals for the creator's published cards.
   * The response is keyed by PUBLIC slug and never exposes the private source
   * slug or any replay identity. Other viewers receive only their own rows.
   * A published card advertises a rule-defined build, so its totals key on
   * the classifier's slugs: neither a build check-in nor an opponent
   * correction ever counts toward a card.
   *
   * @param {string} userId
   * @returns {Promise<Array<{publicSlug: string, total: number, wins: number, losses: number}>>}
   * @param {{includeRemoved?: boolean, publicSlugs?: string[]}} [opts]
   */
  async listOwnerReplayStats(userId, opts = {}) {
    const published = await this.db.communityBuilds
      .find(
        { ownerUserId: userId, ...(opts.includeRemoved ? {} : { removed: false }), ...(opts.publicSlugs ? { slug: { $in: opts.publicSlugs } } : {}) },
        {
          projection: {
            _id: 0,
            slug: 1,
            sourceSlug: 1,
            "build.slug": 1,
          },
        },
      )
      .toArray();
    /** @param {Record<string, any>} row */
    const sourceFor = (row) => String(row.sourceSlug || row.build?.slug || "");
    const sourceSlugs = published
      .map(sourceFor)
      .filter(Boolean);
    const counts = sourceSlugs.length > 0
      ? await this.db.games
      .aggregate([
        {
          $match: {
            userId,
            $or: [
              { _customBuildSlug: { $in: sourceSlugs } },
              { "buildIntent.detected.slug": { $in: sourceSlugs } },
              { _customOpponentStrategySlug: { $in: sourceSlugs } },
              { "buildIntent.opponent.detected.slug": { $in: sourceSlugs } },
            ],
            ...STATS_GAME_MATCH, isResumedFromReplay: { $ne: true },
          },
        },
        {
          // A replay can match one authored build on each perspective. Unwind
          // both provenance slots so published cards get the correct owner
          // totals without making the two builds compete for one count.
          $project: {
            result: 1,
            _customReplaySlugs: {
              $setUnion: [
                {
                  $filter: {
                    input: [DETECTOR_SLUG_EXPR, DETECTOR_OPP_SLUG_EXPR],
                    as: "slug",
                    cond: { $in: ["$$slug", sourceSlugs] },
                  },
                },
                [],
              ],
            },
          },
        },
        { $unwind: "$_customReplaySlugs" },
        {
          $group: {
            _id: "$_customReplaySlugs",
            total: { $sum: 1 },
            wins: {
              $sum: {
                $cond: [
                  { $in: [
                    { $toLower: { $ifNull: ["$result", ""] } },
                    ["win", "victory"],
                  ] },
                  1,
                  0,
                ],
              },
            },
            losses: {
              $sum: {
                $cond: [
                  { $in: [
                    { $toLower: { $ifNull: ["$result", ""] } },
                    ["loss", "defeat"],
                  ] },
                  1,
                  0,
                ],
              },
            },
          },
        },
      ])
      .toArray()
      : [];
    const bySource = new Map(
      counts.map((row) => [String(row._id || ""), row]),
    );
    return published.map((row) => {
      const count = bySource.get(sourceFor(row));
      return {
        publicSlug: String(row.slug || ""),
        total: Math.max(0, Number(count?.total) || 0),
        wins: Math.max(0, Number(count?.wins) || 0),
        losses: Math.max(0, Number(count?.losses) || 0),
      };
    });
  }

  /** @param {string} userId */
  async listOwnerBuilds(userId) {
    return listOwnerBuilds(this.db, userId, (publicSlugs) => this.listOwnerReplayStats(userId, { includeRemoved: true, publicSlugs }));
  }

  /**
   * Balanced "top-N per matchup" listing used by the Arcade Stock
   * Market to build a universe of builds that spans every matchup.
   * The default `listPublic` (sort=top, global) skews to whichever
   * race dominates vote counts — for a Protoss-heavy community that
   * collapses the universe to PvX, hiding ZvX/TvX entirely. This
   * method groups by matchup and keeps the top `perMatchup` builds in
   * each bucket so every matchup gets representation.
   *
   * One Mongo aggregation, served by the
   * `{matchup, removed, votes: -1}` index. The empty-string matchup
   * (legacy unclassified rows) gets its own bucket so those builds
   * still surface.
   *
   * @param {{ perMatchup?: number, totalCap?: number }} [opts]
   * @returns {Promise<{ items: object[] }>}
   */
  async listArcadeUniverse(opts = {}) {
    const perMatchup = Math.min(Math.max(1, Number(opts.perMatchup) || 12), 50);
    const totalCap = Math.min(Math.max(1, Number(opts.totalCap) || 200), 500);
    const items = await this.db.communityBuilds
      .aggregate([
        { $match: { removed: false } },
        { $sort: { votes: -1, publishedAt: -1 } },
        {
          $group: {
            _id: { $ifNull: ["$matchup", ""] },
            items: {
              $push: {
                slug: "$slug",
                ownerUserId: "$ownerUserId",
                title: "$title",
                description: "$description",
                matchup: "$matchup",
                authorName: "$authorName",
                votes: "$votes",
                publishedAt: "$publishedAt",
                updatedAt: "$updatedAt",
                build: publicBuildMongoExpression("$build"),
              },
            },
          },
        },
        {
          $project: {
            _id: 0,
            matchup: "$_id",
            items: { $slice: ["$items", perMatchup] },
          },
        },
        { $unwind: "$items" },
        { $replaceRoot: { newRoot: "$items" } },
        { $sort: { matchup: 1, votes: -1, publishedAt: -1 } },
        { $limit: totalCap },
      ])
      .toArray();
    return {
      items: items.map((row) => publicCommunityBuildSnapshot(row)),
    };
  }

  /**
   * @param {Record<string, any>} filter
   * @param {{limit: number, offset: number}} page
   */
  async _listControversial(filter, page) {
    const items = await this.db.communityBuilds
      .aggregate([
        { $match: filter },
        {
          $addFields: {
            up: { $size: { $ifNull: ["$upvotes", []] } },
            down: { $size: { $ifNull: ["$downvotes", []] } },
          },
        },
        { $addFields: { total: { $add: ["$up", "$down"] }, minV: { $min: ["$up", "$down"] }, maxV: { $max: ["$up", "$down"] } } },
        { $addFields: { controversy: { $cond: [
          { $and: [{ $gte: ["$total", 4] }, { $gt: ["$minV", 0] }] },
          { $pow: ["$total", { $divide: ["$minV", "$maxV"] }] }, 0,
        ] } } },
        { $sort: { controversy: -1, minV: -1, total: -1, publishedAt: -1 } },
        { $skip: page.offset },
        { $limit: page.limit + 1 },
        // Keep the public inclusion projection last so vote arrays and
        // computed ranking fields never leave the service.
        { $project: PUBLIC_AGGREGATE_PROJECTION },
      ])
      .toArray();
    const hasMore = items.length > page.limit;
    const total = await this.db.communityBuilds.countDocuments(filter);
    return {
      items: await this._withAuthorRecords(items.slice(0, page.limit)),
      hasMore,
      total,
      offset: page.offset,
      limit: page.limit,
    };
  }

  /**
   * Public detail — full build content. 404s when removed.
   * Exposes `ownerUserId` only for named authors so the frontend can link
   * to the author profile page without making anonymous rows linkable.
   *
   * @param {string} slug
   */
  async getPublic(slug) {
    const row = await this.db.communityBuilds.aggregate([
      { $match: { slug, removed: false } },
      { $limit: 1 },
      // Keep detail responses on the same explicit public allowlist as the
      // collection view. In particular, sourceSlug links the publication to
      // a user's private library and must never cross this boundary.
      { $project: { ...PUBLIC_AGGREGATE_PROJECTION, build: {
        ...publicBuildMongoExpression("$build"),
        buildOrder: referenceBuildOrderMongoExpression("$build.buildOrder"),
      } } },
    ]).next();
    return row ? (await this._withAuthorRecords([row]))[0] : null;
  }

  /**
   * Web sitemap entries: published builds and opt-in public profiles
   * (services/communitySitemap.js). Slugs, handles and dates only.
   *
   * @param {{includeProfiles?:boolean}} [options]
   * @returns {ReturnType<typeof communitySitemap>}
   */
  async sitemap(options = {}) {
    return communitySitemap(this.db.communityBuilds, options);
  }

  /**
   * The signed-out quick-search palette's Community builds
   * (services/communityQuickSearch.js): at most eight slim rows, no count.
   *
   * @param {string} query
   * @param {{limit?: number}} [options]
   * @returns {ReturnType<typeof quickSearchCommunityBuilds>}
   */
  async quickSearchPublic(query, options = {}) {
    return quickSearchCommunityBuilds(this.db.communityBuilds, query, options);
  }

  /**
   * Public author profile aggregate. Returns null when the author has
   * no published builds OR when none of their builds carry a public
   * `authorName` — that's the implicit "no public profile" opt-out.
   * Users who never declare a display name on a publish stay private.
   *
   * @param {string} userId — internal UUID (not Clerk id)
   * @param {{maxTimeMS?:number,slimProfile?:boolean}} [options]
   * @returns {Promise<{
   *   userId: string,
   *   displayName: string,
   *   joinedAt: Date | null,
   *   builds: object[],
   *   totalBuilds: number,
   *   totalVotes: number,
   *   primaryRace: string | null,
   *   topMatchup: string | null,
   *   topBuild: object | null,
   *   recent: object[],
   * } | null>}
   */
  async getAuthor(userId, options = {}) {
    if (!userId) return null;
    const { slimProfile, ...queryOptions } = options;
    const projection = slimProfile ? { _id: 0, slug: 1, title: 1, matchup: 1, authorName: 1, ownerUserId: 1,
      description: { $substrCP: [{ $cond: [{ $eq: [{ $type: "$description" }, "string"] }, "$description", ""] }, 0, 4000] },
      votes: 1, publishedAt: 1, updatedAt: 1, build: { race: "$build.race" } } : PUBLIC_AGGREGATE_PROJECTION;
    const rawBuilds = await this.db.communityBuilds.aggregate([
      { $match: { ownerUserId: userId, removed: false } },
      { $sort: { publishedAt: -1 } },
      { $limit: PUBLIC_AUTHOR_BUILD_LIMIT },
      { $project: { ...projection, voteCounts: PUBLIC_AUTHOR_VOTE_COUNTS } },
    ], queryOptions).toArray();
    const allBuilds = rawBuilds.map((row) => publicCommunityBuildSnapshot(row));
    if (allBuilds.length === 0) return null;
    // Anonymous publications are excluded from the profile entirely, not
    // merely used as a gate. Otherwise publishing one named build later would
    // retroactively attach every anonymous build (and its votes/stats) to the
    // public author profile.
    const builds = allBuilds.filter(
      (b) => typeof b.authorName === "string" && b.authorName.trim().length > 0,
    );
    if (builds.length === 0) return null;
    // Most-recent declared authorName wins as the canonical display.
    const displayName = builds[0].authorName.trim();
    const totalVotes = builds.reduce(
      (acc, b) => acc + (Number.isFinite(b.votes) ? b.votes : 0),
      0,
    );
    /** @type {Record<string, number>} */
    const raceCounts = {};
    /** @type {Record<string, number>} */
    const matchupCounts = {};
    for (const b of builds) {
      const r = b.build?.race;
      if (r) raceCounts[r] = (raceCounts[r] || 0) + 1;
      if (b.matchup) matchupCounts[b.matchup] = (matchupCounts[b.matchup] || 0) + 1;
    }
    const primaryRace = pickDominant(raceCounts, builds.length, 0.6);
    const topMatchup = pickTop(matchupCounts);
    const topBuild = builds.reduce((best, cur) => {
      if (!best) return cur;
      return (cur.votes ?? 0) > (best.votes ?? 0) ? cur : best;
    }, /** @type {any} */ (null));
    const voteCounts = rawBuilds[allBuilds.indexOf(topBuild)]?.voteCounts;
    const joinedAt = builds.length
      ? builds.reduce((earliest, b) => {
          const t = b.publishedAt ? new Date(b.publishedAt).getTime() : NaN;
          if (!Number.isFinite(t)) return earliest;
          if (earliest == null || t < earliest) return t;
          return earliest;
        }, /** @type {number | null} */ (null))
      : null;
    return {
      userId,
      displayName,
      joinedAt: joinedAt != null ? new Date(joinedAt) : null,
      builds,
      totalBuilds: builds.length,
      totalVotes,
      primaryRace,
      topMatchup,
      topBuild: voteCounts ? { ...topBuild, voteCounts } : topBuild,
      recent: builds.slice(0, 5),
    };
  }

  /**
   * @param {string} userId
   * @param {string} slug
   * @param {1 | -1 | 0} delta
   */
  async vote(userId, slug, delta) {
    if (delta !== 1 && delta !== -1 && delta !== 0) {
      const err = new Error("delta must be -1, 0 or 1");
      /** @type {any} */ (err).status = 400;
      throw err;
    }
    // Return the preimage from the same atomic pipeline write. It gives us
    // both the old vote and this operation's authoritative resulting score,
    // even while other accounts vote concurrently.
    const before = await this.attemptPublicWrite(() => this.db.communityBuilds.findOneAndUpdate(
      { slug, removed: false },
      [
        { $set: {
          upvotes: { [delta === 1 ? "$setUnion" : "$setDifference"]: [{ $ifNull: ["$upvotes", []] }, [userId]] },
          downvotes: { [delta === -1 ? "$setUnion" : "$setDifference"]: [{ $ifNull: ["$downvotes", []] }, [userId]] },
        } },
        { $set: { votes: { $subtract: [{ $size: "$upvotes" }, { $size: "$downvotes" }] } } },
      ],
      { returnDocument: "before", projection: { upvotes: 1, downvotes: 1, ownerUserId: 1, title: 1 } },
    ));
    if (!before) throw Object.assign(new Error("build_not_found"), { status: 404, code: "build_not_found" });
    const up = new Set(Array.isArray(before.upvotes) ? before.upvotes : []);
    const down = new Set(Array.isArray(before.downvotes) ? before.downvotes : []);
    const previousScore = up.size - down.size;
    const old = up.has(userId) ? 1 : down.has(userId) ? -1 : 0;
    if (delta === 1) up.add(userId); else up.delete(userId);
    if (delta === -1) down.add(userId); else down.delete(userId);
    const votes = up.size - down.size;
    if (Math.round(previousScore) !== Math.round(votes)) this.notifyPublicChanged();
    if (delta === 1 && old !== 1 && before.ownerUserId !== userId) {
      const day = new Date(this.now()).toISOString().slice(0, 10);
      const render = (/** @type {number} */ count) => ({ title: `${count} upvote${count === 1 ? "" : "s"} on ${before.title || "your build"}` });
      await deliverNotification(this.notifications, before.ownerUserId, { kind: "community.vote",
        ...render(1), href: `/community/builds/${encodeURIComponent(slug)}`,
        groupKey: `community-vote:${slug}:${day}`, eventKey: `community-vote:${slug}:${day}:${userId}`, render }, null);
    }
    return { votes, myVote: delta, changed: old !== delta };
  }

  /** @param {string} userId @param {string} slug */
  async myVote(userId, slug) {
    const row = await this.db.communityBuilds.findOne(
      { slug, removed: false },
      { projection: { upvotes: 1, downvotes: 1, votes: 1 } },
    );
    if (!row) throw Object.assign(new Error("build_not_found"), { status: 404, code: "build_not_found" });
    const up = Array.isArray(row.upvotes) ? row.upvotes : [];
    const down = Array.isArray(row.downvotes) ? row.downvotes : [];
    return { votes: up.length - down.length, myVote: up.includes(userId) ? 1 : down.includes(userId) ? -1 : 0 };
  }

  // ── K-anonymous opponent profiles ────────────────────────────────

  /**
   * Compute aggregate stats for one pulseId across ALL users. Returns
   * null if fewer than K_ANONYMITY_THRESHOLD distinct users have faced
   * this opponent — public exposure of single-user data is a privacy
   * leak (you'd be able to recover individual battle tags by cross-
   * referencing).
   *
   * ``strategies`` tallies the classifier's opponent label: a player's
   * private correction of the opponent's build never reaches the public
   * profile.
   *
   * The result carries the resolved SC2Pulse ``pulseCharacterId`` (or
   * null) so the public page can name the opponent by it rather than by
   * the toon handle in its URL.
   *
   * @param {string} pulseId
   */
  async aggregateOpponent(pulseId) {
    if (typeof pulseId !== "string" || !pulseId || pulseId.length > 120) return null;
    const revision = this.opponentAggregates.revision;
    if (await this._opponentRemoved(pulseId)) return null;
    const { filter, pulseCharacterId } = await this._opponentScope(pulseId);
    if (!(await this._opponentFloorMet(filter))) {
      return null;
    }
    const value = await this.opponentAggregates.read(JSON.stringify([pulseId, pulseCharacterId]), async () => {
    const games = await this.db.games
      .find(filter, {
        projection: {
          userId: 1,
          result: 1,
          map: 1,
          "opponent.race": 1,
          "opponent.strategy": 1,
          ...OPP_INTENT_LABEL_PROJECTION,
          _id: 0,
        },
      })
      // Hard cap: aggregate quality saturates long before this, and it
      // bounds memory for celebrity opponents. Most recent-inserted
      // rows win (natural order); counts below reflect the capped set.
      .limit(AGGREGATE_OPPONENT_MAX_GAMES)
      .maxTimeMS(5000)
      .toArray();
    return summarizeOpponentGames(pulseId, pulseCharacterId, games);
    }, revision);
    if (revision !== this.opponentAggregates.revision) throw Object.assign(new Error("community_data_changed"), { status: 503, code: "community_data_changed" });
    return value;
  }

  /** A contribution can change the global k-floor for linked aliases.
   * @param {string} _userId */
  invalidateForUser(_userId) {
    this.availabilityRevision++; this.opponentAvailability.clear(); this.opponentAggregates.invalidate();
    this.notifyPublicChanged();
  }

  /**
   * Whether ``/community/opponents/:pulseId`` has a public profile, for
   * the private dossier's "Public profile" link. Uses the same indexed
   * k-anonymity pre-check as aggregateOpponent (without loading games)
   * and caches the answer per process for an hour, so a dossier load
   * costs at most one ``distinct`` per opponent per hour.
   *
   * @param {string} pulseId
   * @returns {Promise<boolean>}
   */
  async opponentProfileAvailable(pulseId) {
    const revision = this.availabilityRevision;
    const now = this.now();
    const cached = this.opponentAvailability.get(pulseId);
    if (cached && cached.expiresAt > now) return cached.available;
    const { filter } = await this._opponentScope(pulseId);
    const available = !(await this._opponentRemoved(pulseId)) && await this._opponentFloorMet(filter);
    if (revision !== this.availabilityRevision) return false;
    // Re-insert so insertion order is answer age: the cap below drops
    // the oldest answers first.
    this.opponentAvailability.delete(pulseId);
    this.opponentAvailability.set(pulseId, {
      available,
      expiresAt: now + OPPONENT_AVAILABILITY_TTL_MS,
    });
    while (this.opponentAvailability.size > OPPONENT_AVAILABILITY_MAX_ENTRIES) {
      const oldest = this.opponentAvailability.keys().next().value;
      if (oldest === undefined) break;
      this.opponentAvailability.delete(oldest);
    }
    return available;
  }

  /**
   * The games filter for one opponent across every user, and the
   * SC2Pulse character id it resolved to.
   *
   * @param {string} pulseId
   * @returns {Promise<{filter: Record<string, any>, pulseCharacterId: string|null}>}
   */
  async _opponentScope(pulseId) {
    // Discover the canonical SC2Pulse character id for this toon
    // handle from any opponents row that's seen it. If a player
    // ever rebound their Battle.net account, two distinct toon
    // handles may both map to the same pulseCharacterId; we want
    // the cross-toon games to appear in the public aggregate so
    // the k-anonymous profile reflects the same player's full
    // public footprint. ``distinct`` returns at most one id per
    // input toon — opponents.pulseId is unique-per-user, so we
    // grab any user's row and read its character id off.
    const charIdRow = await this.db.opponents.findOne(
      {
        pulseId,
        pulseCharacterId: { $type: "string", $ne: "" },
      },
      { projection: { _id: 0, pulseCharacterId: 1 }, maxTimeMS: 5000 },
    );
    const pulseCharacterId = charIdRow && typeof charIdRow.pulseCharacterId === "string"
      ? charIdRow.pulseCharacterId
      : null;
    /** @type {Record<string, any>} */
    const filter = pulseCharacterId
      ? {
          ...STATS_GAME_MATCH, isResumedFromReplay: { $ne: true },
          $or: [
            { "opponent.pulseId": pulseId },
            { "opponent.pulseCharacterId": pulseCharacterId },
          ],
        }
      : {
          ...STATS_GAME_MATCH, isResumedFromReplay: { $ne: true },
          "opponent.pulseId": pulseId,
        };
    return { filter, pulseCharacterId };
  }

  /**
   * The k-anonymity floor, checked BEFORE materializing rows. This is a
   * public, unauthenticated endpoint: for a heavily-faced opponent (a
   * pro / streamer) the old load-then-count shape let any anonymous
   * caller trigger an unbounded scan+load of every user's games.
   * ``distinct`` resolves from the index without shipping documents.
   *
   * @param {Record<string, any>} filter
   * @returns {Promise<boolean>}
   */
  async _opponentFloorMet(filter) {
    const distinctUserIds = (await this.db.games.distinct("userId", filter, { maxTimeMS: 5000 }))
      .filter((userId) => typeof userId === "string" && userId.length > 0);
    return distinctUserIds.length >= K_ANONYMITY_THRESHOLD;
  }

  // ── Moderation queue ─────────────────────────────────────────────

  /** @param {string} pulseId */
  async _opponentRemoved(pulseId) {
    const decision = await this.db.communityReports.findOne(
      { targetType: "opponent", targetId: pulseId, resolvedAt: { $ne: null } },
      { projection: { _id: 0, resolution: 1 }, sort: { resolvedAt: -1 } },
    );
    return decision?.resolution === "remove";
  }

  /**
   * @param {string} userId — reporter
   * @param {{targetType: string, targetId: string, reason: string, note?: string}} input
   *   ``targetType`` must be 'build'|'opponent'; anything else is
   *   rejected with a 400 below. Typed wide because the route passes
   *   the raw request-body string through for exactly that check.
   * @param {{registeredTarget?: boolean}} [opts] ``registeredTarget`` is
   *   set only by the service that owns a ``registerReportTarget`` kind
   *   (after its own rollout, visibility and ownership checks). The
   *   public community route never sets it, so it keeps accepting only
   *   build|opponent.
   */
  async report(userId, input, opts = {}) {
    const external = opts.registeredTarget ? this.reportTargets.get(input.targetType) || null : null;
    if (!["build", "opponent"].includes(input.targetType) && !external) {
      const err = new Error("targetType must be build|opponent");
      /** @type {any} */ (err).status = 400;
      throw err;
    }
    if (external && !(await external.exists(String(input.targetId)))) {
      const err = new Error("report_target_not_found");
      /** @type {any} */ (err).status = 404;
      throw err;
    }
    const reason = String(input.reason || "").slice(0, 80);
    if (!reason) {
      const err = new Error("reason required");
      /** @type {any} */ (err).status = 400;
      throw err;
    }
    const targetId = String(input.targetId);
    // Per-(reporter, target) dedup: one open report per user per
    // target. Without it a single user could flood the moderation
    // queue with duplicate rows; the caller can also tell the user
    // "already reported" instead of silently stacking. Registered
    // targets auto-hide on distinct reporters, so there it is one report
    // per user EVER: after a moderator dismisses, the same accounts
    // can't immediately re-hide the content.
    const existing = await this.db.communityReports.findOne(
      external
        ? { reporterUserId: userId, targetType: input.targetType, targetId }
        : {
          reporterUserId: userId,
          targetType: input.targetType,
          targetId,
          resolvedAt: null,
        },
      { projection: { _id: 1 } },
    );
    if (existing) {
      return { alreadyReported: true };
    }
    await this.db.communityReports.insertOne(
      stampVersion(
        {
          id: crypto.randomUUID(),
          reporterUserId: userId,
          targetType: input.targetType,
          targetId,
          reason,
          note: String(input.note || "").slice(0, 1000),
          createdAt: new Date(),
          resolvedAt: null,
          resolution: null,
        },
        COLLECTIONS.COMMUNITY_REPORTS,
      ),
    );
    if (external) {
      // Auto-hide is driven by DISTINCT open reporters, so one account
      // can never hide content on its own.
      const reporters = await this.db.communityReports.distinct("reporterUserId", {
        targetType: input.targetType,
        targetId,
        resolvedAt: null,
      });
      await external.onReported(targetId, reporters.length);
    }
    return { alreadyReported: false };
  }

  countOpenReports() {
    return this.db.communityReports.countDocuments({ resolvedAt: null }, { maxTimeMS: 5000 });
  }

  /** @returns {Promise<{items: object[], total: number, capped: boolean}>} */
  async listReports() {
    const items = await this.db.communityReports
      .find({ resolvedAt: null }, { projection: { _id: 0 } })
      .sort({ createdAt: 1 })
      .limit(100)
      .toArray();
    // Registered targets describe themselves (title, snippet, link,
    // auto-hidden state) so the admin queue can review in context.
    for (const [kind, handlers] of this.reportTargets) {
      const ids = [...new Set(items.filter((r) => r.targetType === kind).map((r) => r.targetId))];
      if (ids.length === 0) continue;
      const described = await handlers.describe(ids);
      for (const item of items) {
        if (item.targetType === kind) item.target = described.get(item.targetId) || null;
      }
    }
    await this._describeBuiltinReportTargets(items);
    const total = await this.countOpenReports();
    return { items, total, capped: total > 100 };
  }

  /** @param {Array<Record<string, any>>} items */
  async _describeBuiltinReportTargets(items) {
    /** @param {string} kind */
    const ids = (kind) => [...new Set(items.filter((item) => item.targetType === kind).map((item) => item.targetId))];
    const buildIds = ids("build");
    const opponentIds = ids("opponent");
    const [buildRows, opponentRows] = await Promise.all([
      buildIds.length ? this.db.communityBuilds.find({ slug: { $in: buildIds } }, { projection: { _id: 0, slug: 1, title: 1, description: 1, removed: 1 } }).toArray() : [],
      opponentIds.length ? this.db.opponents.find({ pulseId: { $in: opponentIds } }, { projection: { _id: 0, pulseId: 1, displayNameSample: 1 } }).toArray() : [],
    ]);
    const builds = new Map(buildRows.map((row) => [row.slug, row]));
    const opponents = new Map(opponentRows.map((row) => [row.pulseId, row]));
    const hidden = new Map(await Promise.all(opponentIds.map(async (id) => /** @type {[string, boolean]} */ ([id, await this._opponentRemoved(id)]))));
    for (const item of items) {
      if (item.targetType === "build") {
        const target = builds.get(item.targetId);
        item.target = target ? { title: target.title, snippet: target.description || "Community build", hidden: Boolean(target.removed) } : null;
      } else if (item.targetType === "opponent") {
        const target = opponents.get(item.targetId);
        item.target = target ? { title: target.displayNameSample || item.targetId, snippet: "Public opponent profile", hidden: hidden.get(item.targetId) === true } : null;
      }
    }
  }

  /**
   * @param {string} adminUserId
   * @param {string} reportId
   * @param {{action: 'dismiss'|'remove', note?: string}} input
   */
  async resolveReport(adminUserId, reportId, input) {
    const note = String(input.note || "").slice(0, 500);
    const report = await this.db.communityReports.findOne({ id: reportId, resolvedAt: null });
    if (!report) {
      const err = new Error("report_not_found");
      /** @type {any} */ (err).status = 404;
      /** @type {any} */ (err).code = "report_not_found";
      throw err;
    }
    if (input.action === "remove" && report.targetType === "build") {
      await this.unpublish("admin", report.targetId, {
        adminUserId,
        reason: note || "moderator_action",
      });
    }
    const external = this.reportTargets.get(report.targetType) || null;
    if (external) {
      if (input.action === "remove") await external.remove(report.targetId, adminUserId, note);
      else await external.restore(report.targetId);
    }
    // One decision settles every open report for the same target.
    let result;
    try {
      result = await this.db.communityReports.updateMany(
        { targetType: report.targetType, targetId: report.targetId, resolvedAt: null },
        {
          $set: {
            resolvedAt: new Date(),
            resolvedBy: adminUserId,
            resolution: input.action,
            resolutionNote: note || null,
          },
        },
      );
    } finally {
      if (report.targetType === "opponent") {
        this.invalidateForUser("");
        if (typeof report.targetId === "string") await markAllFingerprintRaces(this.db, report.targetId);
      }
    }
    return { resolved: result.modifiedCount };
  }

  // ── Internals ────────────────────────────────────────────────────

  /**
   * Reserve a deterministic slug for one private source. Concurrent first
   * publishes therefore contend on the existing unique slug index instead of
   * inserting two public rows with different random slugs.
   *
   * @param {string} ownerUserId
   * @param {string} sourceSlug
   * @returns {Promise<string>}
   */
  async _uniqueSlug(ownerUserId, sourceSlug) {
    if (!this.slugSecret) throw new Error("community_slug_secret_required");
    const reservation = crypto
      .createHmac("sha256", this.slugSecret)
      .update("community-build-source-v1\0")
      .update(ownerUserId)
      .update("\0")
      .update(sourceSlug)
      .digest("hex")
      .slice(0, 32);
    for (let i = 0; i < 5; i++) {
      const candidate =
        i === 0 ? `build-${reservation}` : `build-${reservation}-${i + 1}`;
      const exists = await this.db.communityBuilds.findOne(
        { slug: candidate },
        { projection: { _id: 1, ownerUserId: 1, sourceSlug: 1 } },
      );
      if (
        !exists ||
        (exists.ownerUserId === ownerUserId && exists.sourceSlug === sourceSlug)
      ) {
        return candidate;
      }
    }
    // Fallback — astronomically unlikely.
    return `build-${crypto.randomBytes(8).toString("hex")}`;
  }
}

/**
 * Fold one opponent's (capped) games into the public aggregate, from the
 * opponent's perspective, or null when the sample itself falls below the
 * k-anonymity floor.
 *
 * @param {string} pulseId
 * @param {string|null} pulseCharacterId
 * @param {Array<Record<string, any>>} games
 */
function summarizeOpponentGames(pulseId, pulseCharacterId, games) {
  const distinctUsers = new Set(
    games
      .map((g) => g.userId)
      .filter((userId) => typeof userId === "string" && userId.length > 0),
  );
  // The indexed pre-check applies to the complete match set. A single
  // prolific contributor can still occupy the entire bounded sample while
  // four sparse contributors sit beyond the 20k cap. Never publish that
  // sample: the aggregate itself must independently satisfy k-anonymity.
  if (distinctUsers.size < K_ANONYMITY_THRESHOLD) {
    return null;
  }
  let wins = 0;
  let losses = 0;
  /** @type {Record<string, number>} */
  const strategies = {};
  /** @type {Record<string, {wins: number, losses: number}>} */
  const byMap = {};
  /** @type {string|undefined} */
  let race = undefined;
  for (const g of games) {
    // From the opponent's perspective: their wins are our losses.
    if (g.result === "Defeat") wins += 1;
    if (g.result === "Victory") losses += 1;
    if (!race && g.opponent?.race) race = g.opponent.race;
    const st = opponentDetectorView(g).strategy;
    if (st) strategies[st] = (strategies[st] || 0) + 1;
    if (g.map) {
      if (!byMap[g.map]) byMap[g.map] = { wins: 0, losses: 0 };
      if (g.result === "Defeat") byMap[g.map].wins += 1;
      if (g.result === "Victory") byMap[g.map].losses += 1;
    }
  }
  const total = wins + losses;
  return {
    pulseId,
    pulseCharacterId,
    race,
    contributors: distinctUsers.size,
    games: games.length,
    wins,
    losses,
    winRate: total > 0 ? wins / total : 0,
    strategies,
    byMap,
  };
}

module.exports = { CommunityService, K_ANONYMITY_THRESHOLD, publicCommunityBuildSnapshot };
