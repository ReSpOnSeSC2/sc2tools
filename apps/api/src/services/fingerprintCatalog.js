"use strict";

const { buildJobLock } = require("../util/jobLock");
const { FingerprintStore, valid } = require("./fingerprintStore");
const { isSortMemoryLimit } = require("./fingerprintScan");
const { PackedProfile, REFRESH_MS } = require("./fingerprintIndex");
const { raceVariants } = require("./opponentIdentityMatcher");

/** @typedef {"T"|"P"|"Z"} Race */
/** @typedef {import("./fingerprintIndex").Entry} Entry */
/** @typedef {import("./fingerprintStore").Snapshot} Snapshot */
/** @typedef {import("./fingerprintStore").Manifest} Manifest */
/** @typedef {Pick<import("../db/connect").DbContext,"db"|"fingerprintProfiles"|"fingerprintChanges">} Database */
/** @typedef {import("./communityFingerprints").CommunityFingerprints} Community */
/** @typedef {Map<string,PackedProfile|null>} Delta */

const CHECK_MS = REFRESH_MS - 3 * 60_000;
const TICK_MS = 10_000;
const COALESCE_MS = 20_000;
const PATCH_LIMIT = 8 * 1024 * 1024;
const BATCH = 64;
const LEASE_MS = 5 * 60_000;
const RETRY_MS = 60_000;
/** @type {Race[]} */
const RACES = ["T", "P", "Z"];

/** Each instance can read snapshots. Only one process publishes changes
 * across all races, including the overlap during a rolling deployment. */
class FingerprintCatalog {
  /** @param {Database} db @param {Community} community @param {any} [logger] */
  constructor(db, community, logger) {
    this.store = new FingerprintStore(db.fingerprintProfiles);
    this.queue = db.fingerprintChanges;
    this.lock = buildJobLock({ collection: db.db.collection("jobLocks"),
      key: "raceFingerprintCatalog", leaseMs: LEASE_MS, now: Date.now });
    this.community = community;
    this.index = community.index;
    this.logger = logger;
    this.repair = new Set();
    /** @type {Map<Race,{until:number,sortDelay:number}>} */
    this.retry = new Map();
    /** @type {WeakMap<Entry[],Pick<Snapshot,"version"|"verifiedAt">>} */
    this.loaded = new WeakMap();
    /** @type {WeakMap<Entry[],Promise<void>>} */
    this.warming = new WeakMap();
    /** @type {Map<string,Pick<Snapshot,"version"|"verifiedAt">>} */
    this.current = new Map();
    this.checkedAt = 0;
    this.stopped = false;
    this.initialized = false;
    this.turn = 0;
    /** @type {ReturnType<typeof setTimeout>|undefined} */
    this.timer = undefined;
    /** @type {Promise<void>|undefined} */
    this.running = undefined;
    community.catalog = this;
  }

  /** @param {string} race */
  invalidate(race) {
    this.repair.add(race);
    this.retire(race);
  }

  /** @param {string} race */
  retire(race) {
    const active = this.index.races.get(race);
    if (active?.ready) {
      active.release?.();
      this.index.races.delete(race);
    }
  }

  /** Never use a partial or expired generation. The original live stream
   * is still available if persistence is offline, stale or incompatible.
   * @param {string} race @param {string} [retryVersion] @returns {Promise<PackedProfile[]|null>} */
  async restore(race, retryVersion) {
    if (this.repair.has(race)) return null;
    let version;
    const current = this.current.get(race);
    try {
      const head = await this.store.head(race);
      if (!head || !valid(head, race) || head.verifiedAt + REFRESH_MS <= Date.now()) return null;
      version = head.version;
      if (version === retryVersion) throw new Error("fingerprint_profile_incomplete");
      const rows = await this.store.read(race, head, bytes => this.index.reserve(race, bytes));
      if (head.verifiedAt + REFRESH_MS <= Date.now()) throw new Error("fingerprint_snapshot_expired");
      const tag = { version, verifiedAt: head.verifiedAt };
      if (this.current.get(race) === current) this.current.set(race, tag);
      this.loaded.set(rows, tag);
      return rows;
    } catch (err) {
      const active = this.index.races.get(race);
      if (active?.progress) {
        active.progress.profiles = 0;
        active.bytes = 0;
      }
      if (err instanceof Error && ["fingerprint_profile_invalid", "fingerprint_profile_incomplete"].includes(err.message)) {
        if (version && !retryVersion) return this.restore(race, version);
        this.invalidate(race);
      }
      this.logger?.warn?.({ race }, "fingerprint_restore_deferred");
      return null;
    }
  }

  /** @param {string} race @param {Entry[]} rows */
  accepted(race, rows) {
    const head = this.loaded.get(rows);
    const hot = this.index.races.get(race);
    if (!head || hot?.ready !== rows) return;
    if (head.version !== this.current.get(race)?.version) this.retire(race);
    else hot.expires = Math.min(hot.expires, head.verifiedAt + REFRESH_MS);
  }

  /** Only the background worker waits for compilation. A visitor can
   * always compare against the complete original snapshot immediately.
   * @param {string} race @param {Entry[]} rows */
  prepareScreen(race, rows) {
    if (rows.length < BATCH || this.stopped) return;
    const existing = this.warming.get(rows);
    if (existing) return existing;
    const active = () => !this.stopped && this.index.races.get(race)?.ready === rows;
    if (!active()) return;
    // Preserve other resident races when a queued edit changes only one.
    const resident = [...this.index.races.values()].flatMap(state => state.ready || []);
    const job = this.community.screenCache.warm(resident, active).catch(() => {
      this.logger?.warn?.({ race }, "fingerprint_screen_deferred");
    });
    this.warming.set(rows, job);
    return job;
  }

  /** An on-demand restore already needs the CPU for the visitor's first
   * comparison. Don't unpack the same records in parallel for warmup.
   * @param {string} race @param {Entry[]} rows */
  afterSearch(race, rows) {
    if (!this.warming.has(rows) && rows.length >= BATCH) {
      setTimeout(() => { void this.prepareScreen(race, rows); }, 500).unref?.();
    }
  }

  /** @param {Race} race @param {Date} [cutoff] */
  async sync(race, cutoff) {
    if (!this.initialized) {
      await this.lock.ensureIndexes();
      this.initialized = true;
    }
    const owner = await this.lock.acquire();
    if (!owner) return;
    const check = async () => {
      if (this.stopped || !await this.lock.extend(owner)) throw new Error("fingerprint_writer_stopped");
    };
    try {
      await this.update(race, check, cutoff);
    } finally {
      await this.lock.release(owner);
    }
  }

  /** @param {Race} race @param {()=>Promise<void>} check @param {Date} [cutoff] */
  async update(race, check, cutoff) {
    const started = Date.now();
    const filter = { race, ...(cutoff ? { changedAt: { $lte: cutoff } } : {}) };
    let pending = await this.queue.find(filter, { sort: { changedAt: 1, _id: 1 }, limit: BATCH, timeoutMS: 5000 }).toArray();
    const previous = await this.store.head(race);
    const firstVisit = !this.current.has(race);
    const existing = this.index.races.get(race)?.ready;
    if (existing && this.loaded.has(existing) && this.loaded.get(existing)?.version !== previous?.version) this.retire(race);
    const initial = !previous || !valid(previous, race) || this.repair.has(race);
    const sweep = initial || !previous || previous.verifiedAt + CHECK_MS <= started
      || pending.some(row => row.pulseId === "*");
    if (previous && !sweep && !pending.length) {
      this.current.set(race, { version: previous.version, verifiedAt: previous.verifiedAt });
      await this.prewarm(race, previous);
      return;
    }
    if (sweep && !initial) pending = await this.queue.find({ race }, { projection: { token: 1 },
      limit: 50_000, batchSize: 1024, timeoutMS: 10000 }).toArray();
    const profiles = initial ? {} : { ...previous?.profiles };
    const state = this.index.races.get(race);
    let hot = state?.ready;
    let verifiedAt = sweep ? started : previous?.verifiedAt || started;
    /** @type {Delta} */
    const delta = new Map();
    let patchable = true;
    if (initial) {
      // Join a first visitor's in-flight build. A fresh installation
      // requires only one full scan, even with concurrent requests.
      hot = await this.community.entries(raceVariants(race));
      // An earlier request may already have finished. Publishing it
      // must not extend freshness beyond its original verification.
      if (state?.ready === hot) verifiedAt = Math.min(verifiedAt, state.expires - REFRESH_MS);
      const packed = hot.filter(row => row instanceof PackedProfile);
      if (packed.length !== hot.length) throw new Error("fingerprint_catalog_unpacked");
      await this.store.write(race, profiles, packed, check);
    } else {
      const ids = sweep ? await this.differences(race, profiles) : pending.map(row => String(row.pulseId));
      patchable = await this.rebuild(race, ids, profiles, delta, check, !!hot);
    }
    await check();
    const next = await this.store.publish(race, previous, profiles, verifiedAt);
    this.current.set(race, { version: next.version, verifiedAt: next.verifiedAt });
    this.repair.delete(race);
    this.activate(race, patchable ? hot : undefined, previous, next, delta, initial);
    const ready = this.index.races.get(race)?.ready;
    if (ready) await this.prepareScreen(race, ready);
    // Boot may have joined a scan that started before this queue read.
    // Leave those tokens for the next pass. Concurrent uploads always
    // change the token, even when timestamps happen to be identical.
    if (!initial) await this.acknowledge(pending);
    if (sweep) await this.store.prune(race, profiles, check);
    else if (previous) await this.store.retire(race, previous, profiles, pending.map(row => row.pulseId));
    if (firstVisit && !initial && !hot) await this.prewarm(race, next);
    const publication = next.version === previous?.version ? "unchanged"
      : !initial && previous?.digest === next.digest ? "verified" : "published";
    this.logger?.info?.({ race, sweep, publication, patched: delta.size, profiles: Object.keys(profiles).length,
      ms: Date.now() - started }, "fingerprint_catalog_ready");
  }

  /** @param {any[]} pending */
  async acknowledge(pending) {
    for (let i = 0; i < pending.length; i += 128) {
      await this.queue.deleteMany({ $or: pending.slice(i, i + 128).map(row => ({ _id: row._id, token: row.token })) },
        { timeoutMS: 5000 });
      if (i + 128 < pending.length) await new Promise(resolve => setTimeout(resolve, 400));
    }
  }

  /** Restore on boot where it fits without evicting a player's current race.
   * @param {Race} race @param {Snapshot} snapshot */
  async prewarm(race, snapshot) {
    if (this.stopped) return;
    const state = this.index.races.get(race);
    if (state) {
      if (state.ready) await this.prepareScreen(race, state.ready);
      return;
    }
    const used = [...this.index.races.values()].reduce((n, state) => n + state.bytes, 0);
    if (used && used + snapshot.bytes > this.index.budget) return;
    const rows = await this.community.entries(raceVariants(race));
    await this.prepareScreen(race, rows);
  }

  /** @param {Race} race @param {Manifest} profiles */
  async differences(race, profiles) {
    const stamps = await this.community.sourceStamps(raceVariants(race));
    const ids = new Set([...Object.keys(profiles), ...stamps.keys()]);
    return [...ids].filter(id => profiles[id]?.[0] !== stamps.get(id));
  }

  /** @param {Race} race @param {string[]} ids @param {Manifest} profiles
   * @param {Delta} delta @param {()=>Promise<void>} check @param {boolean} patchable */
  async rebuild(race, ids, profiles, delta, check, patchable) {
    let retained = 0;
    for (let i = 0; i < ids.length; i += BATCH) {
      await check();
      const part = ids.slice(i, i + BATCH);
      const entries = await this.community.streamFingerprints(raceVariants(race), part, undefined, true);
      const found = new Map(entries.map(row => [row.pulseId, row]));
      const packed = [];
      for (const id of part) {
        const entry = found.get(id);
        if (entry?.stamp === profiles[id]?.[0]) continue;
        const profile = entry ? new PackedProfile(entry) : null;
        if (profile) packed.push(profile);
        else delete profiles[id];
        retained += profile?.bytes || 0;
        if (patchable && retained > PATCH_LIMIT) {
          delta.clear();
          patchable = false;
        }
        if (patchable) delta.set(id, profile);
      }
      await this.store.write(race, profiles, packed);
      if (i + BATCH < ids.length) await new Promise(resolve => setTimeout(resolve, 200));
    }
    return patchable;
  }

  /** @param {Race} race @param {Entry[]|undefined} before @param {Snapshot|null} previous
   * @param {Snapshot} next @param {Delta} delta @param {boolean} initial */
  activate(race, before, previous, next, delta, initial) {
    const state = this.index.races.get(race);
    const rows = state?.ready;
    if (!state || !rows) return;
    if (before !== rows || (!initial && this.loaded.get(rows)?.version !== previous?.version)) {
      this.retire(race);
      return;
    }
    this.index.publish(race, rows, delta, next.verifiedAt);
    if (state.ready) this.loaded.set(state.ready, { version: next.version, verifiedAt: next.verifiedAt });
  }

  /** Idle ticks do one small queue lookup. Rotate across races so a
   * large import cannot permanently delay another character's update. */
  async tick(coalesce = false) {
    const cutoff = coalesce ? new Date(Date.now() - COALESCE_MS) : undefined;
    const ready = await this.queue.distinct("race", cutoff ? { changedAt: { $lte: cutoff } } : {}, { timeoutMS: 5000 });
    if (this.current.size && this.checkedAt + 60_000 <= Date.now()) {
      const versions = await this.store.versions(RACES);
      for (const [race, tag] of this.current) {
        if (versions.get(race) === tag.version) continue;
        this.current.delete(race);
        this.retire(race);
      }
      this.checkedAt = Date.now();
    }
    for (let i = 0; i < RACES.length; i++) {
      const race = RACES[this.turn++ % RACES.length];
      const retry = this.retry.get(race);
      if (retry && retry.until > Date.now()) continue;
      const head = this.current.get(race);
      if (head && head.verifiedAt + CHECK_MS > Date.now() && !this.repair.has(race) && !ready.includes(race)) continue;
      try {
        await this.sync(race, cutoff);
        this.retry.delete(race);
      } catch (error) {
        // Keep the queue and the original expiry intact. A failed race
        // must not slow down healthy races or trigger a costly scan on
        // every rotation. Never log the Mongo error or any character IDs.
        const sortDelay = isSortMemoryLimit(error)
          ? Math.min(REFRESH_MS, Math.max(RETRY_MS, 2 * (retry?.sortDelay || 0))) : 0;
        const retryMs = sortDelay || RETRY_MS;
        this.retry.set(race, { until: Date.now() + retryMs, sortDelay });
        if (!this.stopped) this.logger?.warn?.({ race, retryMs, reason: sortDelay ? "sort_memory_limit" : "sync" },
          "fingerprint_catalog_deferred");
      }
      break;
    }
  }

  start() {
    if (this.timer || this.running) return;
    this.stopped = false;
    const schedule = (/** @type {number} */ ms) => {
      this.timer = setTimeout(() => {
        this.timer = undefined;
        let delay = TICK_MS;
        this.running = this.tick(true).catch(() => {
          delay = RETRY_MS;
          if (!this.stopped) this.logger?.warn?.("fingerprint_catalog_deferred");
        }).finally(() => {
          this.running = undefined;
          if (!this.stopped) schedule(delay);
        });
      }, ms);
      this.timer.unref?.();
    };
    schedule(1000);
  }

  async stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    await this.running;
  }
}

module.exports = { FingerprintCatalog };
