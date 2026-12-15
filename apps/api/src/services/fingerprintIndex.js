"use strict";

const { serialize, deserialize } = require("node:v8");
const { deflateRawSync, inflateRawSync } = require("node:zlib");

/** @typedef {ReturnType<import("./opponentRaceFingerprint").fingerprint>} Fingerprint */
/** @typedef {ReturnType<import("./opponentReplayContext").ratingPeriods>} Periods */
/** @typedef {{pulseId:string,vector:Float32Array,games:number,named:boolean,fingerprint:Fingerprint,recent:Fingerprint[],revision:string,periods?:Periods}} Entry */
/** @typedef {Pick<Fingerprint,"layout"|"routines"|"assignmentTiming">} Survey */
/** @typedef {{remaining:Omit<Fingerprint,keyof Survey>,recent:Fingerprint[],periods?:Periods}} Detail */
/** @typedef {{entries:Promise<Entry[]>,expires:number,bytes:number}} CachedRace */

const REFRESH_MS = 15 * 60_000;
const BACKOFF_MS = 30_000;
const PAYLOAD_LIMIT = 64 * 1024 * 1024;
const SINGLE_RACE_LIMIT = 96 * 1024 * 1024;

/** The bytes are process-local and never accepted from disk or clients.
 * V8 preserves Map key types, floating-point precision and typed arrays.
 * Copy the exact length so a small entry cannot pin an entire zlib slab.
 * @param {unknown} value */
function pack(value) {
  const bytes = deflateRawSync(serialize(value), { level: 1 });
  const stored = Buffer.allocUnsafeSlow(bytes.length);
  bytes.copy(stored);
  return stored;
}

/** A race can contain thousands of profiles, each with hundreds of Maps
 * and arrays. Store one compressed record per character. Only the survey
 * fields participate in population counts and routine selection. */
class PackedProfile {
  #survey;
  #detail;

  /** @param {Entry} row */
  constructor(row) {
    this.pulseId = row.pulseId;
    this.games = row.games;
    this.named = row.named;
    this.revision = row.revision;
    this.paceSamples = row.fingerprint.paceSamples;
    const { layout, routines, assignmentTiming, ...remaining } = row.fingerprint;
    this.#survey = pack({ layout, routines, assignmentTiming });
    this.#detail = pack({ remaining, recent: row.recent, periods: row.periods });
    this.bytes = this.#survey.length + this.#detail.length;
  }

  /** Keep the query's exact routine keys only. This does not change the
   * denominator for a routine that wasn't seen in this candidate's games.
   * @param {Fingerprint} [query] @returns {Survey} */
  survey(query) {
    const summary = /** @type {Survey} */ (deserialize(inflateRawSync(this.#survey)));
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
    const { remaining, recent, periods } = /** @type {Detail} */ (deserialize(inflateRawSync(this.#detail)));
    return { fingerprint: { ...remaining, ...summary }, recent, periods };
  }

  get fingerprint() { return this.read(this.survey()).fingerprint; }
  get recent() { return /** @type {Detail} */ (deserialize(inflateRawSync(this.#detail))).recent; }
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

  /** @param {string} key @param {()=>Promise<Entry[]>} build */
  getOrBuild(key, build) {
    const now = Date.now();
    for (const [race, entry] of this.races) if (entry.expires <= now) this.races.delete(race);
    const hit = this.races.get(key);
    if (hit) {
      this.races.delete(key);
      this.races.set(key, hit);
      return hit.entries;
    }
    const entries = this.idle.then(build);
    const race = { entries, expires: Infinity, bytes: 0 };
    this.races.set(key, race);
    this.idle = entries.then(rows => {
      race.bytes = rows.reduce((n, row) => n + (row instanceof PackedProfile ? row.bytes : 0), 0);
      race.expires = Date.now() + REFRESH_MS;
      this.evict(race);
    }, () => {
      race.bytes = 0;
      race.expires = Date.now() + BACKOFF_MS;
    });
    return entries;
  }

  /** Evict as the stream grows, rather than temporarily retaining an
   * entire extra race. Refuse an oversized build as an unavailable search
   * instead of publishing a partial ranking or exhausting the API process.
   * @param {string} key @param {number} bytes */
  reserve(key, bytes) {
    const entry = this.races.get(key);
    if (!entry || entry.expires !== Infinity) return;
    entry.bytes += bytes;
    if (entry.bytes > SINGLE_RACE_LIMIT) throw new Error("fingerprint_index_capacity");
    this.evict(entry);
  }

  /** Keep at least the latest completed race so its next poll can
   * retrieve the result, even if that one race exceeds the cache budget.
   * @param {CachedRace} newest */
  evict(newest) {
    let total = 0;
    for (const entry of this.races.values()) total += entry.bytes;
    for (const [key, entry] of this.races) {
      if (total <= this.budget) break;
      if (entry === newest || !entry.bytes) continue;
      total -= entry.bytes;
      this.races.delete(key);
    }
  }
}

module.exports = { FingerprintIndex, PackedProfile };
