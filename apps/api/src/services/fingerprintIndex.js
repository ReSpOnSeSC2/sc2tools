"use strict";

const codec = require("./fingerprintCodec");

/** @typedef {ReturnType<import("./opponentRaceFingerprint").fingerprint>} Fingerprint */
/** @typedef {ReturnType<import("./opponentReplayContext").ratingPeriods>} Periods */
/** @typedef {{pulseId:string,vector:Float32Array,games:number,named:boolean,fingerprint:Fingerprint,recent:Fingerprint[],revision:string,periods?:Periods,stamp?:string}} Entry */
/** @typedef {Pick<Fingerprint,"layout"|"routines"|"assignmentTiming">} Survey */
/** @typedef {{remaining:Omit<Fingerprint,keyof Survey>,recent:Fingerprint[],periods?:Periods}} Detail */
/** @typedef {Map<string,PackedProfile>} Reusable */
/** @typedef {{entries:Promise<Entry[]>,expires:number,bytes:number,started:number,progress?:{stage:"queued"|"building",profiles:number},previous?:Reusable,ready?:Entry[],waiting?:boolean,release?:()=>void}} CachedRace */

const REFRESH_MS = 15 * 60_000;
// Revalidate before reuse. Bound the lifetime even for a never-changing
// source, including any old row that predates reliable update stamps.
const MAX_REUSE_MS = 6 * 60 * 60_000;
const BACKOFF_MS = 30_000;
// One visible polling interval plus five seconds of network margin.
const HANDOFF_MS = 65_000;
const PAYLOAD_LIMIT = 64 * 1024 * 1024;
const SINGLE_RACE_LIMIT = 96 * 1024 * 1024;

/** A race can contain thousands of profiles, each with hundreds of Maps
 * and arrays. Store one compressed record per character. Only the survey
 * fields participate in population counts and routine selection. */
class PackedProfile {
  #survey;
  #detail;

  /** @param {Entry|Buffer} row */
  constructor(row) {
    let header;
    if (Buffer.isBuffer(row)) {
      const restored = codec.fromStorage(row);
      header = restored.header;
      this.#survey = restored.summary;
      this.#detail = restored.detail;
    } else {
      const { layout, routines, assignmentTiming, ...remaining } = row.fingerprint;
      header = { ...row, paceSamples: row.fingerprint.paceSamples };
      this.#survey = codec.pack("survey", { layout, routines, assignmentTiming });
      this.#detail = codec.pack("detail", { remaining, recent: row.recent, periods: row.periods });
    }
    this.pulseId = header.pulseId;
    this.games = header.games;
    this.named = header.named;
    this.revision = header.revision;
    this.stamp = header.stamp;
    this.paceSamples = header.paceSamples;
    this.bytes = this.#survey.length + this.#detail.length;
  }

  /** @param {Buffer} bytes */
  static fromStorage(bytes) {
    if (!Buffer.isBuffer(bytes)) throw new Error("fingerprint_profile_invalid");
    return new PackedProfile(bytes);
  }

  toStorage() { return codec.toStorage(this, this.#survey, this.#detail); }

  /** Keep the query's exact routine keys only. This does not change the
   * denominator for a routine that wasn't seen in this candidate's games.
   * @param {Fingerprint} [query] @returns {Survey} */
  survey(query) {
    const summary = /** @type {Survey} */ (codec.unpack("survey", this.#survey));
    if (query) {
      const records = new Map();
      for (const [key, value] of summary.routines.records) {
        if (query.routines.records.has(key)) records.set(key, value);
      }
      summary.routines.records = records;
    }
    return summary;
  }

  /** @param {Survey} summary */
  read(summary) {
    const { remaining, recent, periods } = /** @type {Detail} */ (codec.unpack("detail", this.#detail));
    return { fingerprint: { ...remaining, ...summary }, recent, periods };
  }

  get fingerprint() { return this.read(this.survey()).fingerprint; }
  get recent() { return /** @type {Detail} */ (codec.unpack("detail", this.#detail)).recent; }
  get vector() { return this.fingerprint.vector; }
}

/** Single-flight even across races. A build that takes longer than the
 * request deadline continues once, and every retry joins that same work.
 * Retain only complete results. Never evict a subset of a race's players. */
class FingerprintIndex {
  /** @param {number} [budget] */
  constructor(budget = PAYLOAD_LIMIT) {
    this.budget = budget;
    /** @type {Map<string,CachedRace>} */
    this.races = new Map();
    this.idle = Promise.resolve();
  }

  /** @param {string} key @param {(previous?:Reusable)=>Promise<Entry[]>} build */
  getOrBuild(key, build) {
    const now = Date.now();
    const hit = this.races.get(key);
    this.races.delete(key);
    if (hit && hit.expires > now) {
      this.races.set(key, hit);
      return hit.entries;
    }
    // Transfer the compressed objects only. Do not keep the old promise
    // or serve its expired ranking while checking the two replay seats.
    const previous = new Map();
    if (hit?.ready && now - hit.started < MAX_REUSE_MS) {
      for (const row of hit.ready) if (row instanceof PackedProfile && row.stamp) previous.set(row.pulseId, row);
    }
    return this.enqueue(key, build, previous, previous.size && hit ? hit.started : now);
  }

  /** @param {string} key @param {(previous?:Reusable)=>Promise<Entry[]>} build
   * @param {Reusable} previous @param {number} started */
  enqueue(key, build, previous, started) {
    const entries = this.idle.then(() => {
      if (!previous.size || Date.now() - race.started >= MAX_REUSE_MS) {
        previous.clear();
        race.bytes = 0;
        race.started = Date.now();
      }
      race.progress = { stage: "building", profiles: 0 };
      return build(previous.size ? previous : undefined);
    });
    /** @type {CachedRace} */
    const race = { entries, expires: Infinity, bytes: 0, started, previous, progress: { stage: "queued", profiles: 0 } };
    for (const row of previous.values()) race.bytes += row.bytes;
    this.races.set(key, race);
    this.idle = entries.then(rows => {
      delete race.progress;
      delete race.previous;
      race.ready = rows;
      race.bytes = rows.reduce((n, row) => n + (row instanceof PackedProfile ? row.bytes : 0), 0);
      race.expires = Math.min(Date.now() + REFRESH_MS, race.started + MAX_REUSE_MS);
      this.evict(race);
      // A competing race can evict this entire result on its first
      // allocation. Hold the build queue, never the completed promise,
      // until the next poll has a reference or the caller has gone away.
      if (race.waiting && rows.length) return this.handoff(race);
    }, () => {
      delete race.progress;
      delete race.previous;
      race.bytes = 0;
      race.expires = Date.now() + BACKOFF_MS;
    });
    return entries;
  }

  /** @param {CachedRace} race */
  handoff(race) {
    const ms = Math.min(HANDOFF_MS, race.expires - Date.now());
    if (ms <= 0) return;
    return new Promise(resolve => {
      const release = () => {
        clearTimeout(timer);
        delete race.release;
        resolve(undefined);
      };
      const timer = setTimeout(release, ms);
      timer.unref?.();
      race.release = release;
    });
  }

  /** Mark only requests that actually timed out. A late or failed
   * request must never hold or release another generation's place.
   * @param {string} key @param {Promise<Entry[]>} entries @param {number} ms */
  async acquire(key, entries, ms) {
    const race = this.races.get(key);
    /** @type {ReturnType<typeof setTimeout>|undefined} */
    let timer;
    /** @type {Promise<never>} */
    const deadline = new Promise((_resolve, reject) => {
      timer = setTimeout(() => {
        if (race?.entries === entries && race.progress) race.waiting = true;
        reject(new Error("fingerprint_index_building"));
      }, ms);
    });
    try {
      const rows = await Promise.race([entries, deadline]);
      if (race?.entries === entries) race.release?.();
      return rows;
    } finally {
      clearTimeout(timer);
    }
  }

  /** @param {string} key */
  preparation(key) {
    const state = this.races.get(key)?.progress;
    return state && { ...state };
  }

  /** Atomically replace the hot snapshot after a successful database
   * publication. Readers that already hold an array finish on that copy.
   * @param {string} key @param {Entry[]} expected @param {Map<string,PackedProfile|null>} changes
   * @param {number} verifiedAt */
  publish(key, expected, changes, verifiedAt) {
    const race = this.races.get(key);
    if (!race || race.ready !== expected) return;
    if (changes.size) {
      const rows = expected.filter(row => !changes.has(row.pulseId));
      for (const entry of changes.values()) if (entry) rows.push(entry);
      const bytes = rows.reduce((n, row) => n + (row instanceof PackedProfile ? row.bytes : 0), 0);
      if (bytes > SINGLE_RACE_LIMIT) {
        race.release?.();
        this.races.delete(key);
        return;
      }
      rows.sort((a, b) => a.pulseId < b.pulseId ? -1 : a.pulseId > b.pulseId ? 1 : 0);
      race.ready = rows;
      race.entries = Promise.resolve(rows);
      race.bytes = bytes;
      this.evict(race);
    }
    race.expires = Math.min(verifiedAt + REFRESH_MS, race.started + MAX_REUSE_MS);
  }

  /** Drop missing and changed profiles before allocating replacements.
   * @param {string} key @param {Reusable} previous */
  retained(key, previous) {
    const race = this.races.get(key);
    if (race?.previous !== previous || !race.progress) return;
    race.bytes = 0;
    for (const row of previous.values()) race.bytes += row.bytes;
    race.progress.profiles = previous.size;
  }

  /** Evict as the stream grows, rather than temporarily retaining an
   * entire extra race. Refuse an oversized build as an unavailable search
   * instead of publishing a partial ranking or exhausting the API process.
   * @param {string} key @param {number} bytes */
  reserve(key, bytes) {
    const entry = this.races.get(key);
    if (!entry || entry.expires !== Infinity) return;
    if (entry.progress) entry.progress.profiles++;
    entry.bytes += bytes;
    if (entry.bytes > SINGLE_RACE_LIMIT) throw new Error("fingerprint_index_capacity");
    this.evict(entry);
  }

  /** Keep one complete race even if it exceeds the cache budget. A
   * catalog publication can run alongside the serial queue. In that
   * case protect the active stream's reservations or its waiting poll,
   * even if we have to evict the just-published snapshot.
   * @param {CachedRace} newest */
  evict(newest) {
    let total = 0;
    let protectedRace = newest;
    for (const entry of this.races.values()) {
      total += entry.bytes;
      // At most one build or handoff can own the queue.
      if (entry.progress?.stage === "building" || entry.release) protectedRace = entry;
    }
    for (const [key, entry] of this.races) {
      if (total <= this.budget) break;
      if (entry === protectedRace || !entry.bytes) continue;
      total -= entry.bytes;
      // Reclaim a queued refresh's reusable bytes without cancelling its
      // place in the queue or allowing a second build for the same race.
      if (entry.previous) {
        entry.previous.clear();
        entry.bytes = 0;
      } else this.races.delete(key);
    }
  }
}

module.exports = { FingerprintIndex, PackedProfile, REFRESH_MS, SINGLE_RACE_LIMIT };
