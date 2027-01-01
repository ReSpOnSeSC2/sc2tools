"use strict";

const { createHash, randomUUID } = require("node:crypto");
const { PackedProfile, SINGLE_RACE_LIMIT } = require("./fingerprintIndex");
const { isDuplicateKey } = require("../util/jobLock");
const { stampVersion } = require("../db/schemaVersioning");
const { COLLECTIONS } = require("../config/constants");

/** @typedef {Record<string,[string,string,number]>} Manifest */
/** @typedef {{_id:string,version:string,verifiedAt:number,profiles:Manifest,digest:string,bytes:number}} Snapshot */
/** @typedef {import("mongodb").Collection<any>} Collection */

// Bump the namespace whenever inputs, eligibility or the stored aggregates
// change. A rolling deploy can keep reading its own complete generation.
const SCHEMA = "fp1:";
const MAX_PROFILES = 60_000;
const CHUNK = 64;
const MAX_PATCH = 1024;
const TOON = /^\d+-S2-\d+-\d+$/;
/** @param {string} race */
const key = race => SCHEMA + race;
/** @param {string} race @param {string} digest */
const record = (race, digest) => key(race) + ":" + digest;
/** @param {Buffer} data */
const checksum = data => createHash("sha256").update(data).digest("base64url");
/** @param {Manifest} profiles */
const digest = profiles => checksum(Buffer.from(JSON.stringify(profiles)));

/** @param {Snapshot|null} head @param {string} race */
function valid(head, race) {
  if (!head || head._id !== key(race) || typeof head.version !== "string"
    || !Number.isSafeInteger(head.verifiedAt) || head.verifiedAt > Date.now() + 5000
    || !head.profiles || typeof head.profiles !== "object" || Array.isArray(head.profiles)) return false;
  const ids = Object.keys(head.profiles);
  let bytes = 0;
  return ids.length <= MAX_PROFILES && ids.every(id => {
    const item = head.profiles[id];
    return TOON.test(id) && Array.isArray(item) && item.length === 3 && typeof item[0] === "string"
      && item[0].length > 0 && item[0].length <= 100 && typeof item[1] === "string"
      && /^[\w-]{43}$/.test(item[1]) && Number.isSafeInteger(item[2]) && item[2] > 0
      && (bytes += item[2]) <= SINGLE_RACE_LIMIT;
  }) && bytes === head.bytes && head.digest === digest(head.profiles);
}

/** The fp1 checksum includes field order. Mongo can sort dotted $set paths
 * differently from insertion order. Delete removed keys and merge a literal
 * document instead: existing keys stay in place and new keys append in the
 * same order as the writer's copy. Full rebuilds may reorder existing keys.
 * @param {Snapshot} prior @param {Snapshot} head */
function manifestPatch(prior, head) {
  const { profiles, version, verifiedAt, bytes, digest } = head;
  const metadata = stampVersion({ version, verifiedAt, bytes, digest }, COLLECTIONS.FINGERPRINT_PROFILES);
  if (prior.digest === digest) return { $set: metadata };
  const edits = /** @type {Manifest} */ ({});
  const removed = [];
  const keys = Object.keys(profiles);
  let index = 0;
  for (const id of Object.keys(prior.profiles)) {
    if (!profiles[id]) removed.push("profiles." + id);
    else if (keys[index++] !== id) return null;
  }
  for (const id of keys) {
    const old = prior.profiles[id], next = profiles[id];
    if (!old || old[0] !== next[0] || old[1] !== next[1] || old[2] !== next[2]) edits[id] = next;
  }
  const count = Object.keys(edits).length;
  if (count + removed.length > MAX_PATCH) return null;
  return [
    ...(removed.length ? [{ $unset: removed }] : []),
    { $set: { ...metadata, ...(count ? { profiles: { $mergeObjects: ["$profiles", { $literal: edits }] } } : {}) } },
  ];
}

/** Immutable compressed records are written before a single race pointer
 * is changed. A crash cannot publish half of an import. No match verdicts,
 * uploader information, display names or raw replays are stored here. */
class FingerprintStore {
  /** @param {Collection} collection */
  constructor(collection) {
    this.collection = collection;
  }

  /** @param {string} race */
  async head(race) {
    const doc = await this.collection.findOne({ _id: key(race) }, { timeoutMS: 5000 });
    return /** @type {Snapshot|null} */ (doc);
  }

  /** @param {string[]} races */
  async versions(races) {
    const rows = await this.collection.find({ _id: { $in: races.map(key) } },
      { projection: { version: 1 }, timeoutMS: 5000 }).toArray();
    return new Map(rows.map(doc => [doc._id.slice(SCHEMA.length), doc.version]));
  }

  /** @param {string} race @param {Snapshot} snapshot
   * @param {(bytes:number)=>void} reserve */
  async read(race, snapshot, reserve) {
    const ids = Object.values(snapshot.profiles).map(item => record(race, item[1]));
    if (!ids.length) return [];
    // Target about 6 MiB per trip on a large, remote race restore. Avoid
    // dozens of serial getMore calls for many small compressed profiles.
    const batchSize = Math.max(64, Math.min(1024, Math.floor(6 * 1024 * 1024 * ids.length / snapshot.bytes)));
    const cursor = this.collection.find({ _id: { $in: ids } },
      { batchSize, maxTimeMS: 30000, promoteBuffers: true });
    const profiles = [];
    let bytes = 0;
    for await (const doc of cursor) {
      if (!Buffer.isBuffer(doc.data) || (bytes += doc.data.length) > SINGLE_RACE_LIMIT + 4 * 1024 * 1024) {
        throw new Error("fingerprint_profile_invalid");
      }
      const hash = checksum(doc.data);
      const row = PackedProfile.fromStorage(doc.data);
      const expected = snapshot.profiles[row.pulseId];
      if (doc._id !== record(race, hash) || !expected || expected[1] !== hash
        || expected[0] !== row.stamp || expected[2] !== row.bytes) {
        throw new Error("fingerprint_profile_invalid");
      }
      reserve(row.bytes);
      profiles.push(row);
      if (profiles.length % 32 === 0) await new Promise(resolve => setImmediate(resolve));
    }
    if (profiles.length !== ids.length) throw new Error("fingerprint_profile_incomplete");
    return profiles.sort((a, b) => a.pulseId < b.pulseId ? -1 : a.pulseId > b.pulseId ? 1 : 0);
  }

  /** @param {string} race @param {Manifest} profiles @param {PackedProfile[]} rows
   * @param {()=>Promise<void>} [check] */
  async write(race, profiles, rows, check) {
    for (let i = 0; i < rows.length; i += CHUNK) {
      if (i % (CHUNK * 8) === 0) await check?.();
      const ops = rows.slice(i, i + CHUNK).map(row => {
        if (!row.stamp || !TOON.test(row.pulseId)) throw new Error("fingerprint_profile_invalid");
        const data = row.toStorage(), hash = checksum(data);
        profiles[row.pulseId] = [row.stamp, hash, row.bytes];
        const replacement = stampVersion({ data }, COLLECTIONS.FINGERPRINT_PROFILES);
        return { replaceOne: { filter: { _id: record(race, hash) }, replacement, upsert: true } };
      });
      await this.collection.bulkWrite(ops, { ordered: false, timeoutMS: 20000 });
      // Keep a bulk import below the write rate of the shared Atlas tier.
      if (i + CHUNK < rows.length) await new Promise(resolve => setTimeout(resolve, 200));
    }
  }

  /** @param {string} race @param {Snapshot|null} prior @param {Manifest} profiles @param {number} verifiedAt */
  async publish(race, prior, profiles, verifiedAt) {
    const bytes = Object.values(profiles).reduce((sum, item) => sum + item[2], 0);
    const head = { _id: key(race), version: randomUUID(), profiles, verifiedAt, bytes, digest: digest(profiles) };
    stampVersion(head, COLLECTIONS.FINGERPRINT_PROFILES);
    if (!valid(head, race)) throw new Error("fingerprint_snapshot_invalid");
    if (!prior) {
      try {
        await this.collection.insertOne(head, { timeoutMS: 10000 });
        return head;
      } catch (err) {
        if (!isDuplicateKey(err)) throw err;
      }
    } else {
      const filter = { _id: head._id, version: prior.version };
      const options = { timeoutMS: 10000 };
      const trusted = valid(prior, race);
      if (trusted && prior.digest === head.digest && prior.verifiedAt === verifiedAt) {
        // Duplicate queue tokens still require the version fence before
        // acknowledgment. Avoid rotating every other instance's hot cache.
        if (await this.collection.findOne(filter, { ...options, projection: { _id: 1 } })) return prior;
      } else {
        const patch = trusted ? manifestPatch(prior, head) : null;
        const result = patch
          ? await this.collection.updateOne(filter, patch, options)
          : await this.collection.replaceOne(filter, head, options);
        if (result.matchedCount) return head;
      }
    }
    throw new Error("fingerprint_snapshot_superseded");
  }

  /** @param {string} race @param {Snapshot} prior @param {Manifest} profiles
   * @param {string[]} ids */
  async retire(race, prior, profiles, ids) {
    const obsolete = ids.filter(id => prior.profiles[id] && prior.profiles[id][1] !== profiles[id]?.[1])
      .map(id => record(race, prior.profiles[id][1]));
    if (obsolete.length) await this.collection.deleteMany({ _id: { $in: obsolete } }, { timeoutMS: 5000 });
  }

  /** Clear superseded records and orphans from interrupted writes. Run
   * only under the writer lease, after publication. Project identifiers
   * alone so a repair sweep never has to download the stored race again.
   * @param {string} race @param {Manifest} profiles @param {()=>Promise<void>} check */
  async prune(race, profiles, check) {
    const prefix = key(race) + ":";
    const active = new Set(Object.values(profiles).map(item => record(race, item[1])));
    const unused = [];
    const cursor = this.collection.find({ _id: { $gte: prefix, $lt: prefix + "~" } },
      { projection: { _id: 1 }, batchSize: 1024, maxTimeMS: 15000 });
    for await (const row of cursor) if (!active.has(row._id)) unused.push(row._id);
    for (let i = 0; i < unused.length; i += 128) {
      await check();
      await this.collection.deleteMany({ _id: { $in: unused.slice(i, i + 128) } }, { timeoutMS: 15000 });
    }
  }
}

module.exports = { FingerprintStore, valid };
