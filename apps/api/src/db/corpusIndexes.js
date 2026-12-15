"use strict";

// The analysis-corpus change stamp (util/corpusUpdatedAt.js) that a delta reader pages by: owner, stamp, then _id, so
// rows stamped by one bulk write still page in a stable order. Partial on rows that carry the stamp, so the first build
// scans games without holding boot and indexes nothing until rows are stamped. It has its own producer so the guide
// readiness wait (ctx.backgroundIndexes) never includes this full-collection build.
const CORPUS_UPDATED_AT_INDEX = "games_user_updated_at";

/** Optional index work never holds boot. Example: startCorpusStampIndex(ctx, logger).status(CORPUS_UPDATED_AT_INDEX).
 * @param {Pick<import('./connect').DbContext,'games'>} ctx
 * @param {import('pino').Logger|null} logger
 * @returns {import('./guideIndexes').BackgroundIndexBuilds}
 */
function startCorpusStampIndex(ctx, logger) {
  /** @type {import('./guideIndexes').BackgroundIndexStatus} */ let state = "building";
  const started = Date.now();
  const settled = Promise.resolve().then(() => ctx.games.createIndex(
    { userId: 1, updatedAt: 1, _id: 1 },
    { name: CORPUS_UPDATED_AT_INDEX, partialFilterExpression: { updatedAt: { $exists: true } }, timeoutMS: 0 },
  )).then(() => {
    state = "ready";
    logger?.info({ index: CORPUS_UPDATED_AT_INDEX, durationMs: Date.now() - started }, "background_index_ready");
  }, () => {
    state = "failed";
    logger?.warn({ index: CORPUS_UPDATED_AT_INDEX, code: "corpus_stamp_index_failed",
      durationMs: Date.now() - started }, "background_index_failed");
  });
  return { settled, status: name => name === CORPUS_UPDATED_AT_INDEX ? state : null };
}

/** Both perspectives use a race prefix for indexing and a character lookup
 * for the final comparison. These partial indexes do not delay server boot.
 * @param {Pick<import('./connect').DbContext,'games'> & Partial<Pick<import('./connect').DbContext,'fingerprintChanges'>>} ctx
 * @param {import('pino').Logger|null} logger
 */
async function startFingerprintIndexes(ctx, logger) {
  const name = "games_fingerprint";
  try {
    await ctx.games.createIndexes([
      { name: name + "_opponent", key: { "opponent.race": 1, "opponent.pulseId": 1, date: -1 },
        partialFilterExpression: { "opponent.playSignature.version": { $exists: true } } },
      { name: name + "_player", key: { myRace: 1, myToonHandle: 1, date: -1 },
        partialFilterExpression: { "myPlaySignature.version": { $exists: true } } },
      // A recorded display name predates gameplay analysis on some uploads.
      { name: "games_name_history_player", key: { myToonHandle: 1 },
        partialFilterExpression: { myDisplayName: { $exists: true } } },
    ], { timeoutMS: 0 });
    await ctx.fingerprintChanges?.createIndex({ race: 1, changedAt: 1, _id: 1 });
    logger?.info({ index: name }, "background_index_ready");
  } catch {
    logger?.warn({ index: name, code: "fingerprint_indexes_failed" }, "background_index_failed");
  }
}

const SYNC_HASH_INDEXES = Object.freeze([
  { field: "playSignatureSha256", name: "sync_owner_analysis_hash" },
  { field: "replayFile.sha256", name: "sync_owner_original_hash" },
]);

/** Hash lookups are always owner-scoped and may hit either the analysis
 * hash or the verified original from an older upload. Build off the boot path.
 * @param {Pick<import('./connect').DbContext,'games'>} ctx
 * @param {import('pino').Logger|null} logger
 */
async function startReplaySyncIndexes(ctx, logger) {
  try {
    await ctx.games.createIndexes(SYNC_HASH_INDEXES.map(({ name, field }) => ({
      name, key: { userId: 1, [field]: 1 }, partialFilterExpression: { [field]: { $exists: true } },
    })), { timeoutMS: 0 });
  } catch {
    logger?.warn({ code: "replay_sync_indexes_failed" }, "background_index_failed");
  }
}

module.exports = { CORPUS_UPDATED_AT_INDEX, startCorpusStampIndex, startFingerprintIndexes, startReplaySyncIndexes, SYNC_HASH_INDEXES };
