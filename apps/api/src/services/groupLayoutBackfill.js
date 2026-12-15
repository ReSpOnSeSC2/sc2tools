"use strict";

const { buildJobLock } = require("../util/jobLock");
const { MATCHABLE_GAME, removedProfiles } = require("./communityFingerprints");
const { perspectiveTag, MAX_BYTES } = require("./archivedGroupLayout");
const { FingerprintChanges } = require("./fingerprintChanges");

/** @typedef {Record<string, any>} Row */
/** @typedef {Pick<import("../db/connect").DbContext,"db"|"games"|"replaySyncSessions"|"communityReports"|"fingerprintChanges">} Database */
/** @typedef {Pick<import("./archivedGroupLayout").ArchivedGroupLayout,"background">} Reader */
const KEY = "archiveGroupLayout:v1";
const CHECKPOINT = { key: KEY + ":cursor" };
const PAGE = 32;
const MINUTE = 60_000;
const RESCAN = 6 * 60 * MINUTE;
const IO = { maxTimeMS: 1500 };
const STAMP = "replayFile.storedAt";
const MARKERS = ["version", "routineVersion", "sha256", "perspective"];
const PROJECTION = {
  userId: 1, gameId: 1, myToonHandle: 1, myRace: 1, playSignatureSha256: 1,
  "opponent.pulseId": 1, "opponent.toonHandle": 1, "opponent.race": 1,
  [STAMP]: 1, "replayFile.sha256": 1, "replayFile.sizeBytes": 1,
  ...Object.fromEntries(["myFullGroupLayout", "opponent.fullGroupLayout"].flatMap(field =>
    MARKERS.map(k => [field + "." + k, 1]))),
};

/** @param {string|undefined} raw @param {number} fallback @param {number} min @param {number} max */
function bounded(raw, fallback, min, max) {
  const n = Number(raw);
  return raw?.trim() && Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

/** Page only the existing partial backup index. The index has no _id tail,
 * so break same-millisecond ties within that exact timestamp, never by
 * sorting a whole collection or using skip. @param {Database} db @param {Row} state */
async function page(db, state) {
  const opts = { ...IO, projection: PROJECTION, hint: "replay_file_stored_at", limit: PAGE };
  const cursor = state.cursor;
  /** @param {Date} at @param {any} [after] */
  const ties = (at, after) => db.games.find({
    ...MATCHABLE_GAME, [STAMP]: at, ...(after ? { _id: { $gt: after } } : {}),
  }, { ...opts, sort: { _id: 1 } }).toArray();
  if (cursor?.id) {
    const rest = await ties(cursor.at, cursor.id);
    if (rest.length) return { rows: rest, tied: true };
  }
  const rows = await db.games.find({
    ...MATCHABLE_GAME, [STAMP]: { $type: "date", ...(cursor ? { $lt: cursor.at } : {}) },
  }, { ...opts, sort: { [STAMP]: -1 } }).toArray();
  // The storage index has no stable tie ordering. Use the same ObjectId
  // ordering as the bounded exact-timestamp query when resuming mid-page.
  rows.sort((a, b) => +b.replayFile.storedAt - +a.replayFile.storedAt
    || String(a._id).localeCompare(String(b._id)));
  if (rows.length === PAGE) {
    const end = rows[PAGE - 1].replayFile.storedAt;
    const whole = rows.filter(r => +r.replayFile.storedAt > +end);
    if (!whole.length) return { rows: await ties(end), tied: true };
    return { rows: whole, tied: false };
  }
  return { rows, tied: false };
}

/** Select only absent or obsolete perspectives, including an older replay
 * containing just one known toon. @param {Row} row */
function pending(row) {
  const { sha256, sizeBytes } = row.replayFile;
  const opponent = row.opponent || {};
  if (typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256)
      || !Number.isSafeInteger(sizeBytes) || sizeBytes < 4 || sizeBytes > MAX_BYTES
      || typeof row.userId !== "string" || !row.userId || typeof row.gameId !== "string" || !row.gameId
      || (row.playSignatureSha256 && row.playSignatureSha256 !== sha256)
      || (opponent.toonHandle != null && opponent.toonHandle !== opponent.pulseId)
      || opponent.pulseId === row.myToonHandle) return [];
  return [
    { field: "opponent.fullGroupLayout", toon: opponent.pulseId, race: opponent.race, old: opponent.fullGroupLayout },
    { field: "myFullGroupLayout", toon: row.myToonHandle, race: row.myRace, old: row.myFullGroupLayout },
  ].filter(({ toon, race, old }) => {
    const tag = perspectiveTag(toon, race);
    return tag && !(old?.version === 1 && old.routineVersion >= 1
      && old.sha256 === sha256 && old.perspective === tag);
  });
}

/** Fence both identities and the exact archive marker before and after
 * decoding. Any edit, re-upload or exclusion causes a fresh read next pass.
 * @param {Row} row @param {ReturnType<typeof pending>} sides */
function fence(row, sides) {
  const opp = row.opponent || {};
  /** @type {Row} */
  const filter = {
    ...MATCHABLE_GAME, _id: row._id, userId: row.userId, gameId: row.gameId,
    [STAMP]: row.replayFile.storedAt, "replayFile.sha256": row.replayFile.sha256,
    "replayFile.sizeBytes": row.replayFile.sizeBytes, playSignatureSha256: row.playSignatureSha256 ?? null,
    myToonHandle: row.myToonHandle ?? null, myRace: row.myRace ?? null,
    "opponent.pulseId": opp.pulseId ?? null, "opponent.toonHandle": opp.toonHandle ?? null,
    "opponent.race": opp.race ?? null, _replaySyncTagPending: { $exists: false },
  };
  for (const { field, old } of sides) {
    for (const k of MARKERS) filter[field + "." + k] = old?.[k] ?? null;
  }
  return filter;
}

/** One cluster-wide lease, one fixed-size checkpoint and at most one
 * archive per turn. No queues, per-game job documents or boot-time crawl. */
class GroupLayoutBackfill {
  /** @param {{db: Database, reader:Reader|null, logger: Pick<import("pino").Logger,"warn"|"info">,
   *   sync: {inFlight:number}, env?:NodeJS.ProcessEnv, now?:()=>number}} deps */
  constructor({ db, reader, logger, sync, env = process.env, now = Date.now }) {
    this.db = db;
    this.reader = reader;
    this.logger = logger;
    this.now = now;
    this.sync = sync;
    this.enabled = !!reader && env.SC2TOOLS_GROUP_LAYOUT_BACKFILL_DISABLED !== "1";
    this.max = bounded(env.SC2TOOLS_GROUP_LAYOUT_DAILY_LIMIT, 2400, 1, 5000);
    this.delay = bounded(env.SC2TOOLS_GROUP_LAYOUT_INTERVAL_SECONDS, 15, 5, 600) * 1000;
    this.locks = db.db.collection("jobLocks");
    this.lock = buildJobLock({ collection: this.locks, key: KEY, leaseMs: MINUTE, now });
    this.initialized = false;
    this.stopped = false;
    /** @type {NodeJS.Timeout|null} */
    this.timer = null;
    /** @type {Promise<void>|null} */
    this.running = null;
  }

  start() {
    if (this.enabled && !this.running && !this.timer && !this.stopped) this.schedule(MINUTE);
  }

  /** @param {number} ms */
  schedule(ms) {
    this.timer = setTimeout(() => {
      this.timer = null;
      this.running = this.tick().catch(() => {
        this.logger.warn({ code: "archive_layout_retry" }, "archive_layout_backfill_deferred");
        return MINUTE * 5;
      }).then(delay => {
        this.running = null;
        if (!this.stopped) this.schedule(delay);
      });
    }, ms);
    this.timer.unref();
  }

  async stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.running;
  }

  async tick() {
    if (!this.enabled || this.stopped || this.sync.inFlight) return MINUTE;
    if (!this.initialized) {
      await this.lock.ensureIndexes();
      this.initialized = true;
    }
    const owner = await this.lock.acquire();
    if (!owner) return MINUTE;
    try {
      /** @type {Row} */
      const state = await this.locks.findOne(CHECKPOINT, IO) || {};
      const now = this.now(), day = Math.floor(now / 86400000);
      if (state.nextAt > now) return Math.min(state.nextAt - now, RESCAN);
      const used = state.day === day ? state.used : 0;
      if (used >= this.max) return MINUTE * 10;
      const { rows, tied } = await page(this.db, state);
      const i = rows.findIndex(row => pending(row).length > 0);
      const last = rows[i < 0 ? rows.length - 1 : i];
      let cursor = null;
      if (last) {
        const at = last.replayFile.storedAt;
        // A page ending before a timestamp tie is complete. Within a
        // partially processed tie, resume by _id in canonical order.
        const tie = tied || (i >= 0 && +rows[i + 1]?.replayFile.storedAt === +at);
        cursor = { at, ...(tie ? { id: last._id } : {}) };
      }
      if (i >= 0) {
        const retry = await this.process(rows[i], day, used);
        if (retry) return MINUTE;
      }
      const delay = last ? this.delay : RESCAN;
      await this.locks.updateOne(CHECKPOINT, { $set: { cursor, nextAt: this.now() + delay } }, { ...IO, upsert: true });
      if (!last) this.logger.info({ used }, "archive_layout_backfill_pass_complete");
      return delay;
    } finally { await this.lock.release(owner); }
  }

  /** @param {string} userId */
  async syncing(userId) {
    return this.stopped || this.sync.inFlight > 0 || !!await this.db.replaySyncSessions.findOne({
      _id: userId, "run.outcome": null, "run.expiresAt": { $gt: new Date(this.now()) },
    }, { ...IO, projection: { _id: 1 } });
  }

  /** @param {Row} row @param {number} day @param {number} used */
  async process(row, day, used) {
    if (!this.reader || await this.syncing(row.userId)) return true;
    const wanted = pending(row);
    const hidden = await removedProfiles(this.db, wanted.map(side => side.toon));
    const sides = wanted.filter(side => !hidden.has(side.toon));
    if (!sides.length) return false;
    const filter = fence(row, sides);
    if (!await this.db.games.findOne(filter, { ...IO, projection: { _id: 1 } })) return false;
    // Reserve budget first, even if the archive has disappeared or parsing
    // fails. Never log a replay key, player, owner, parser output or error.
    await this.locks.updateOne(CHECKPOINT, { $set: { day, used: used + 1, nextAt: this.now() + this.delay } },
      { ...IO, upsert: true });
    let layouts;
    try {
      layouts = await this.reader.background(row, sides);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "group_layout_busy") return true;
      this.logger.warn({ code: "archive_layout_unavailable" }, "archive_layout_backfill_skipped");
      return false;
    }
    if (!layouts || layouts.length !== sides.length) return false;
    if (await this.syncing(row.userId)) return true;
    if ((await removedProfiles(this.db, sides.map(side => side.toon))).size) return false;
    const fields = Object.fromEntries(sides.map((side, i) => [side.field, layouts[i]]));
    const result = await this.db.games.updateOne(filter, { $set: fields }, IO);
    if (result.modifiedCount) {
      const changes = new FingerprintChanges(this.db);
      for (const side of sides) changes.add(side.race, side.toon);
      await changes.flush(this.logger);
    }
    return false;
  }
}

module.exports = { GroupLayoutBackfill };
