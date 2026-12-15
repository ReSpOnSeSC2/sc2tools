"use strict";

/**
 * Cloud schema versioning. Every document in `sc2tools_saas` carries
 * a `_schemaVersion: number` field. The API stamps it on write; on read,
 * `migrateDoc` rolls older versions forward through the migration chain.
 *
 * Mirrors the registry shape used by the local app's
 * `lib/schema_versioning.js`, so the patterns match between the
 * Express + Mongo cloud and the Node + JSON local install.
 *
 * Public API:
 *   getSpec(collection) -> { collection, currentVersion, versionKey } | null
 *   stampVersion(doc, collection)   // mutates + returns
 *   getOnDiskVersion(doc, collection) -> number | null
 *   migrateDoc(doc, collection, opts)
 *   assertNotTooNew(doc, collection) // throws SchemaTooNewError
 *   registerMigration(m)             // for tests + future migrations
 */

const { COLLECTIONS } = require("../config/constants");

class SchemaMigrationError extends Error {
  /** @param {string} msg */
  constructor(msg) {
    super(msg);
    this.name = "SchemaMigrationError";
  }
}
class SchemaTooNewError extends Error {
  /** @param {string} msg */
  constructor(msg) {
    super(msg);
    this.name = "SchemaTooNewError";
  }
}

const VERSION_KEY = "_schemaVersion";

/** @typedef {{ collection: string, currentVersion: number, versionKey: string }} SchemaSpec */

/**
 * Registry of every collection the API writes to. Bump `currentVersion`
 * any time you change a collection's document shape, then register a
 * `{from_version, to_version, forward, backward}` migration via
 * `registerMigration` so existing documents can roll forward.
 *
 * @type {Readonly<Record<string, SchemaSpec>>}
 */
const REGISTRY = Object.freeze({
  [COLLECTIONS.FINGERPRINT_PROFILES]: { collection: COLLECTIONS.FINGERPRINT_PROFILES, currentVersion: 1, versionKey: VERSION_KEY },
  [COLLECTIONS.FINGERPRINT_CHANGES]: { collection: COLLECTIONS.FINGERPRINT_CHANGES, currentVersion: 1, versionKey: VERSION_KEY },
  [COLLECTIONS.GHOST_EXAMPLES]: { collection: COLLECTIONS.GHOST_EXAMPLES, currentVersion: 1, versionKey: VERSION_KEY },
  [COLLECTIONS.JOB_RUNS]: { collection: COLLECTIONS.JOB_RUNS, currentVersion: 1, versionKey: VERSION_KEY },
  [COLLECTIONS.PULSE_BALANCE_CURRENT]: { collection: COLLECTIONS.PULSE_BALANCE_CURRENT, currentVersion: 1, versionKey: VERSION_KEY },
  [COLLECTIONS.PULSE_BALANCE_DAILY]: { collection: COLLECTIONS.PULSE_BALANCE_DAILY, currentVersion: 1, versionKey: VERSION_KEY },
  [COLLECTIONS.PULSE_BALANCE_ARCHIVE]: { collection: COLLECTIONS.PULSE_BALANCE_ARCHIVE, currentVersion: 1, versionKey: VERSION_KEY },
  [COLLECTIONS.CLASSIFIER_QUALITY]: { collection: COLLECTIONS.CLASSIFIER_QUALITY, currentVersion: 1, versionKey: VERSION_KEY },
  [COLLECTIONS.ADMIN_AUDIT]: { collection: COLLECTIONS.ADMIN_AUDIT, currentVersion: 1, versionKey: VERSION_KEY },
  [COLLECTIONS.SUPPORTERS]: { collection: COLLECTIONS.SUPPORTERS, currentVersion: 1, versionKey: VERSION_KEY },
  [COLLECTIONS.DONATION_MONTHS]: { collection: COLLECTIONS.DONATION_MONTHS, currentVersion: 1, versionKey: VERSION_KEY },
  [COLLECTIONS.SITE_CONFIG]: { collection: COLLECTIONS.SITE_CONFIG, currentVersion: 1, versionKey: VERSION_KEY },
  [COLLECTIONS.PENDING_IDENTITY_DELETIONS]: { collection: COLLECTIONS.PENDING_IDENTITY_DELETIONS, currentVersion: 1, versionKey: VERSION_KEY },
  [COLLECTIONS.BACKUP_RESTORE_STAGING]: { collection: COLLECTIONS.BACKUP_RESTORE_STAGING, currentVersion: 1, versionKey: VERSION_KEY },
  [COLLECTIONS.PUBLIC_YOUTUBE_ARCHIVES]: { collection: COLLECTIONS.PUBLIC_YOUTUBE_ARCHIVES, currentVersion: 1, versionKey: VERSION_KEY },
  [COLLECTIONS.PLAYER_IDENTITIES]: { collection: COLLECTIONS.PLAYER_IDENTITIES, currentVersion: 1, versionKey: VERSION_KEY },
  [COLLECTIONS.PLAYER_IDENTITY_SUBMISSIONS]: { collection: COLLECTIONS.PLAYER_IDENTITY_SUBMISSIONS, currentVersion: 1, versionKey: VERSION_KEY },
  [COLLECTIONS.PLAYER_IDENTITY_DIRECTORY]: { collection: COLLECTIONS.PLAYER_IDENTITY_DIRECTORY, currentVersion: 1, versionKey: VERSION_KEY },
  [COLLECTIONS.PLAYER_CHANNELS]: {
    collection: COLLECTIONS.PLAYER_CHANNELS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.USERS]: {
    collection: COLLECTIONS.USERS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.PROFILES]: {
    collection: COLLECTIONS.PROFILES,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.OPPONENTS]: {
    collection: COLLECTIONS.OPPONENTS,
    // v2 — May 2026 "stuck on TOON id" fix:
    //   * coerce the literal "" stored in ``pulseCharacterId`` (the
    //     value rejected by the API ingest schema, but historically
    //     written by some early agent versions) to unset so the
    //     backfill cron's "missing or empty" filter matches them;
    //   * ensure ``pulseResolveAttemptedAt`` exists (Date|null) so
    //     the same backfill filter has a consistent shape.
    currentVersion: 2,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.OPPONENT_NOTES]: {
    collection: COLLECTIONS.OPPONENT_NOTES,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  // v1 — unified notes: {target:{kind,id}, text, tags, visibility, scope,
  // groupKey?, pinned, readAloud, gameTimeSec?, x?, y?}.
  [COLLECTIONS.NOTES]: {
    collection: COLLECTIONS.NOTES,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.GAMES]: {
    collection: COLLECTIONS.GAMES,
    // v2 — v0.4.3 storage trim: ``earlyBuildLog`` / ``oppEarlyBuildLog``
    // are dropped (derivable from full logs at read time).
    // v3 — v0.4.3 split: heavy fields move to ``game_details``.
    // v4 — v0.4.4 cutover: heavy-field columns are $unset on the
    //      ``games`` collection now that all readers fetch from the
    //      ``game_details`` collection (or from R2 when
    //      ``GAME_DETAILS_STORE=r2``).
    // v5 — 2026-05-17 timebase cutover (issue #308): every stored
    //      timestamp now lives on real LotV game-seconds (22.4 fps)
    //      instead of sc2reader's broken 16 fps scale. Fresh writes
    //      go straight to v5 via ``stampVersion``; historical rows
    //      are bumped by the ``2026-05-17-rescale-timebase``
    //      migration. ``db.games.countDocuments({ _schemaVersion:
    //      { $lt: 5 } })`` reports unmigrated rows.
    // v6 â€” durable custom-build reclassification fencing. Fresh writes may
    //      carry server-private revision/staging/order/provenance/detail-write
    //      lease fields; historical rows
    //      remain valid and acquire them lazily on their next replay write.
    // v7 — split opponent-side custom-strategy provenance from the user's
    //      custom-build provenance so one replay can carry both classifications
    //      without either axis overwriting the other.
    // v8 — optional server-owned ``buildIntent`` (build check-in). While a
    //      confirmed check-in is applied, ``myBuild``/``_customBuildSlug``
    //      carry the declared build and ``buildIntent.detected`` keeps the
    //      classifier's label; likewise an applied opponent correction
    //      (``buildIntent.opponent``) owns ``opponent.strategy``/
    //      ``_customOpponentStrategySlug`` and keeps the classifier's label
    //      in ``buildIntent.opponent.detected``. Rollback restores both.
    currentVersion: 8,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.GAME_DETAILS]: {
    collection: COLLECTIONS.GAME_DETAILS,
    // v2 — 2026-05-17 timebase cutover (issue #308). Same shape as
    // v1 but every ``time`` / ``born_time`` / ``died_time`` /
    // ``unit_timeline`` / ``ability_events`` / ``apmCurve`` second
    // is now on the real 22.4 fps scale.
    currentVersion: 2,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.CUSTOM_BUILDS]: {
    collection: COLLECTIONS.CUSTOM_BUILDS,
    // v2 — 2026-05-17 timebase cutover (issue #308). ``rules[].time_lt``
    // and ``signature[].beforeSec`` thresholds are now wall-clock real
    // seconds, matching the build-log times the matcher reads off
    // games.
    currentVersion: 2,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.CUSTOM_BUILD_REVISIONS]: {
    collection: COLLECTIONS.CUSTOM_BUILD_REVISIONS,
    // {userId, slug, rev, savedAt, doc}: a saved build as it was before a
    // later save replaced it.
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.COMMUNITY_SAVES]: {
    collection: COLLECTIONS.COMMUNITY_SAVES,
    // {slug, userId, savedAt}: unique per pair; counts ``saves`` once.
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.CUSTOM_BUILD_JOBS]: {
    collection: COLLECTIONS.CUSTOM_BUILD_JOBS,
    // Ephemeral, purge-only background classifier lease/progress documents.
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.DEVICE_PAIRINGS]: {
    collection: COLLECTIONS.DEVICE_PAIRINGS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.DEVICE_TOKENS]: {
    collection: COLLECTIONS.DEVICE_TOKENS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.OVERLAY_TOKENS]: {
    collection: COLLECTIONS.OVERLAY_TOKENS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.MULTICHAT_STUDIO]: {
    collection: COLLECTIONS.MULTICHAT_STUDIO,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.MULTICHAT_SOUNDS]: {
    collection: COLLECTIONS.MULTICHAT_SOUNDS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.MULTICHAT_ENGAGEMENT_EVENTS]: {
    collection: COLLECTIONS.MULTICHAT_ENGAGEMENT_EVENTS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.MULTICHAT_VIEWERS]: {
    collection: COLLECTIONS.MULTICHAT_VIEWERS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.MULTICHAT_PREDICTIONS]: {
    collection: COLLECTIONS.MULTICHAT_PREDICTIONS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.MULTICHAT_CLIP_MOMENTS]: {
    collection: COLLECTIONS.MULTICHAT_CLIP_MOMENTS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.PLATFORM_CONNECTIONS]: {
    collection: COLLECTIONS.PLATFORM_CONNECTIONS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.PLATFORM_OAUTH_STATES]: {
    collection: COLLECTIONS.PLATFORM_OAUTH_STATES,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.YOUTUBE_CREATE_OPERATIONS]: {
    collection: COLLECTIONS.YOUTUBE_CREATE_OPERATIONS,
    // Initial durable operation, quota and reusable-stream claim records.
    // Unstamped records from the initial writer are already the same v1 shape.
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.PLATFORM_WEBHOOK_RECEIPTS]: {
    collection: COLLECTIONS.PLATFORM_WEBHOOK_RECEIPTS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.PLATFORM_EVENTS]: {
    collection: COLLECTIONS.PLATFORM_EVENTS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.TWITCH_REWARD_RECEIPTS]: {
    collection: COLLECTIONS.TWITCH_REWARD_RECEIPTS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.YOUTUBE_CHAPTER_RECEIPTS]: {
    collection: COLLECTIONS.YOUTUBE_CHAPTER_RECEIPTS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.TWITCH_AUTOMATION_RECEIPTS]: {
    collection: COLLECTIONS.TWITCH_AUTOMATION_RECEIPTS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  // Operational + ancillary collections. None of these have a
  // multi-version migration history yet — they all started life on
  // v1 and stay there until a future shape change. Listing them here
  // keeps the ``REGISTRY covers every COLLECTIONS entry`` invariant
  // green and makes future bumps a one-line edit instead of "add
  // entry + bump test threshold".
  [COLLECTIONS.IMPORT_JOBS]: {
    collection: COLLECTIONS.IMPORT_JOBS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.MACRO_JOBS]: {
    collection: COLLECTIONS.MACRO_JOBS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.REANALYSIS_JOBS]: {
    collection: COLLECTIONS.REANALYSIS_JOBS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.AGENT_RELEASES]: {
    collection: COLLECTIONS.AGENT_RELEASES,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.COMMUNITY_BUILDS]: {
    collection: COLLECTIONS.COMMUNITY_BUILDS,
    // v2 — 2026-05-17 timebase cutover (issue #308). Same threshold
    // rescale as ``customBuilds``; published community builds carry
    // the same ``rules[].time_lt`` / ``signature[].beforeSec`` shape.
    currentVersion: 2,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.COMMUNITY_REPORTS]: {
    collection: COLLECTIONS.COMMUNITY_REPORTS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.USER_BACKUPS]: {
    collection: COLLECTIONS.USER_BACKUPS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.ARCADE_LEADERBOARD]: {
    collection: COLLECTIONS.ARCADE_LEADERBOARD,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.ADMIN_EVENTS]: {
    collection: COLLECTIONS.ADMIN_EVENTS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.SUPPORT_EMAIL_SYNC]: {
    collection: COLLECTIONS.SUPPORT_EMAIL_SYNC,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.SITE_PRESENCE]: {
    collection: COLLECTIONS.SITE_PRESENCE,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.HUMDINGERS_SAVES]: {
    collection: COLLECTIONS.HUMDINGERS_SAVES,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.HUMDINGERS_PLAY_DAYS]: {
    collection: COLLECTIONS.HUMDINGERS_PLAY_DAYS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.HUMDINGERS_PLAY_PLAYERS]: {
    collection: COLLECTIONS.HUMDINGERS_PLAY_PLAYERS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  // The optional ``tape`` totals (ADR 0113) are additive: a row without
  // them has no tape, so v1 rows need no migration.
  [COLLECTIONS.HUMDINGERS_PLAY_SESSIONS]: {
    collection: COLLECTIONS.HUMDINGERS_PLAY_SESSIONS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.HUMDINGERS_TAPE_CHUNKS]: {
    collection: COLLECTIONS.HUMDINGERS_TAPE_CHUNKS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.MATCH_ROOMS]: {
    collection: COLLECTIONS.MATCH_ROOMS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.DAILY_TALLY]: {
    collection: COLLECTIONS.DAILY_TALLY,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.REVIEW_REQUESTS]: {
    collection: COLLECTIONS.REVIEW_REQUESTS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.REVIEW_COMMENTS]: {
    collection: COLLECTIONS.REVIEW_COMMENTS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.REVIEW_KARMA_EVENTS]: {
    collection: COLLECTIONS.REVIEW_KARMA_EVENTS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.REVIEW_BLOCKS]: {
    collection: COLLECTIONS.REVIEW_BLOCKS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.NOTIFICATIONS]: {
    collection: COLLECTIONS.NOTIFICATIONS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.PLAYER_GOALS]: {
    collection: COLLECTIONS.PLAYER_GOALS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  // Short-lived (TTL) per-user/day browser-ingest counters.
  [COLLECTIONS.BROWSER_INGEST_DAILY]: {
    collection: COLLECTIONS.BROWSER_INGEST_DAILY,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.REPLAY_SYNC_SESSIONS]: {
    collection: COLLECTIONS.REPLAY_SYNC_SESSIONS, currentVersion: 1, versionKey: VERSION_KEY,
  },
  [COLLECTIONS.REPLAY_SYNC_AUDIT]: {
    collection: COLLECTIONS.REPLAY_SYNC_AUDIT, currentVersion: 1, versionKey: VERSION_KEY,
  },
  [COLLECTIONS.COACHING]: {
    collection: COLLECTIONS.COACHING,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.PULSE_ACCOUNTS]: {
    collection: COLLECTIONS.PULSE_ACCOUNTS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.PULSE_CHARACTER_LINKS]: {
    collection: COLLECTIONS.PULSE_CHARACTER_LINKS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.GUIDE_SAMPLES]: {
    collection: COLLECTIONS.GUIDE_SAMPLES,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.GUIDE_STATS]: {
    collection: COLLECTIONS.GUIDE_STATS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.GUIDE_NOTES]: {
    collection: COLLECTIONS.GUIDE_NOTES,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  [COLLECTIONS.GUIDE_VIDEOS]: {
    collection: COLLECTIONS.GUIDE_VIDEOS,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  // Short-lived (TTL) build check-in live records, purge-only.
  [COLLECTIONS.BUILD_INTENT_LIVE]: {
    collection: COLLECTIONS.BUILD_INTENT_LIVE,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
  // Post-stream reports and the delivery channels (docs/notifications.md).
  [COLLECTIONS.STREAM_SESSIONS]: { collection: COLLECTIONS.STREAM_SESSIONS, currentVersion: 1, versionKey: VERSION_KEY },
  [COLLECTIONS.DISCORD_HOOKS]: { collection: COLLECTIONS.DISCORD_HOOKS, currentVersion: 1, versionKey: VERSION_KEY },
  [COLLECTIONS.DISCORD_OUTBOX]: { collection: COLLECTIONS.DISCORD_OUTBOX, currentVersion: 1, versionKey: VERSION_KEY },
  [COLLECTIONS.PUSH_SUBSCRIPTIONS]: { collection: COLLECTIONS.PUSH_SUBSCRIPTIONS, currentVersion: 1, versionKey: VERSION_KEY },
  // Revocable single-game share links (services/gameShares.js).
  [COLLECTIONS.GAME_SHARES]: {
    collection: COLLECTIONS.GAME_SHARES,
    currentVersion: 1,
    versionKey: VERSION_KEY,
  },
});

/** @type {{collection:string,fromVersion:number,toVersion:number,forward:Function,backward:Function,description?:string}[]} */
const MIGRATIONS = [];

/**
 * Add a migration. Migration modules call this at import time; tests
 * call it to inject fixtures.
 *
 * @param {{
 *   collection: string,
 *   fromVersion: number,
 *   toVersion: number,
 *   forward: (doc: object) => object,
 *   backward: (doc: object) => object,
 *   description?: string
 * }} m
 */
function registerMigration(m) {
  if (
    !m ||
    typeof m.collection !== "string" ||
    typeof m.fromVersion !== "number" ||
    typeof m.toVersion !== "number" ||
    typeof m.forward !== "function" ||
    typeof m.backward !== "function"
  ) {
    throw new Error("registerMigration: malformed migration");
  }
  if (!REGISTRY[m.collection]) {
    throw new Error(`registerMigration: unknown collection '${m.collection}'`);
  }
  MIGRATIONS.push(m);
}

/** @param {string} collection */
function getSpec(collection) {
  return Object.prototype.hasOwnProperty.call(REGISTRY, collection)
    ? REGISTRY[collection]
    : null;
}

/** @param {string} collection */
function expectedVersion(collection) {
  const s = getSpec(collection);
  return s ? s.currentVersion : null;
}

/**
 * Mutate `doc` in place to stamp `_schemaVersion = currentVersion`.
 * No-op for unknown collections or non-objects.
 *
 * @param {*} doc
 * @param {string} collection
 */
function stampVersion(doc, collection) {
  const spec = getSpec(collection);
  if (!spec) return doc;
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return doc;
  doc[spec.versionKey] = spec.currentVersion;
  return doc;
}

/** @param {*} doc @param {string} collection */
function getOnDiskVersion(doc, collection) {
  const spec = getSpec(collection);
  if (!spec) return null;
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return null;
  const v = doc[spec.versionKey];
  return typeof v === "number" && Number.isInteger(v) ? v : null;
}

/**
 * @param {string} collection
 * @param {number} fromV
 * @param {number} toV
 */
function _findStep(collection, fromV, toV) {
  for (const m of MIGRATIONS) {
    if (
      m.collection === collection &&
      m.fromVersion === fromV &&
      m.toVersion === toV
    ) {
      return m;
    }
  }
  return null;
}

/**
 * @param {string} collection
 * @param {number} fromV
 * @param {number} toV
 */
function _chainForward(collection, fromV, toV) {
  if (fromV === toV) return [];
  if (toV < fromV) {
    throw new SchemaMigrationError(
      "_chainForward: from > to; use _chainBackward",
    );
  }
  const out = [];
  let cur = fromV;
  while (cur < toV) {
    const step = _findStep(collection, cur, cur + 1);
    if (!step) {
      throw new SchemaMigrationError(
        `missing forward migration for ${collection}: v${cur} -> v${cur + 1}`,
      );
    }
    out.push(step);
    cur += 1;
  }
  return out;
}

/**
 * @param {string} collection
 * @param {number} fromV
 * @param {number} toV
 */
function _chainBackward(collection, fromV, toV) {
  if (fromV === toV) return [];
  if (toV > fromV) {
    throw new SchemaMigrationError(
      "_chainBackward: from < to; use _chainForward",
    );
  }
  const out = [];
  let cur = fromV;
  while (cur > toV) {
    const step = _findStep(collection, cur - 1, cur);
    if (!step) {
      throw new SchemaMigrationError(
        `missing backward migration for ${collection}: v${cur} -> v${cur - 1}`,
      );
    }
    out.push(step);
    cur -= 1;
  }
  return out;
}

/**
 * Apply migrations until `doc`'s version matches `targetVersion`
 * (defaults to the registry's currentVersion). Stamps the target
 * version on success.
 *
 * @param {*} doc
 * @param {string} collection
 * @param {{ targetVersion?: number }} [opts]
 */
function migrateDoc(doc, collection, opts) {
  const spec = getSpec(collection);
  if (!spec) return doc;
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return doc;
  const target =
    opts && typeof opts.targetVersion === "number"
      ? opts.targetVersion
      : spec.currentVersion;
  let onDisk = getOnDiskVersion(doc, collection);
  if (onDisk === null) onDisk = 1;
  if (onDisk === target) {
    doc[spec.versionKey] = target;
    return doc;
  }
  let work = doc;
  if (onDisk < target) {
    for (const step of _chainForward(collection, onDisk, target)) {
      work = step.forward(work);
    }
  } else {
    for (const step of _chainBackward(collection, onDisk, target)) {
      work = step.backward(work);
    }
  }
  if (!work || typeof work !== "object" || Array.isArray(work)) {
    throw new SchemaMigrationError(
      `migration produced non-object for ${collection}`,
    );
  }
  work[spec.versionKey] = target;
  return work;
}

/**
 * @param {*} doc
 * @param {string} collection
 */
function assertNotTooNew(doc, collection) {
  const spec = getSpec(collection);
  if (!spec) return;
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return;
  const onDisk = getOnDiskVersion(doc, collection);
  if (onDisk === null) return;
  if (onDisk > spec.currentVersion) {
    throw new SchemaTooNewError(
      `${collection} doc on disk is v${onDisk} but this writer expects ` +
        `v${spec.currentVersion}; refusing to load.`,
    );
  }
}

module.exports = {
  REGISTRY,
  VERSION_KEY,
  SchemaMigrationError,
  SchemaTooNewError,
  registerMigration,
  getSpec,
  expectedVersion,
  stampVersion,
  getOnDiskVersion,
  migrateDoc,
  assertNotTooNew,
  _internals: { MIGRATIONS },
};
