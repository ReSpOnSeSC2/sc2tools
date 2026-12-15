"use strict";

const { randomUUID } = require("node:crypto");
const { stampVersion } = require("../db/schemaVersioning");
const { COLLECTIONS } = require("../config/constants");

/** @typedef {{fingerprintChanges?:import("mongodb").Collection<any>}} Queue */
/** @typedef {Record<string,any>} Game */
const FINGERPRINT_SEATS = Object.freeze({
  myToonHandle: 1, myRace: 1, "opponent.pulseId": 1, "opponent.race": 1,
});
const TOON = /^\d+-S2-\d+-\d+$/;
const RACES = /^(?:p|protoss|t|terran|z|zerg)$/i;
const TIMEOUT_MS = 1_500;

// One bounded ingest request, restore page or deletion page. Retain only
// distinct character/race keys, never replay bodies, names or owner IDs.
class FingerprintChanges {
  /** @param {Queue} db */
  constructor(db) {
    this.queue = process.env.SC2TOOLS_FINGERPRINT_CATALOG_DISABLED === "1" ? undefined : db.fingerprintChanges;
    /** @type {Map<string,{race:string,pulseId:string}>} */
    this.keys = new Map();
  }

  /** @param {unknown} race @param {unknown} pulseId */
  add(race, pulseId) {
    if (typeof race !== "string" || !RACES.test(race) ||
        typeof pulseId !== "string" || pulseId.length > 200 || !TOON.test(pulseId)) return;
    const code = race[0].toUpperCase();
    this.keys.set(code + ":" + pulseId, { race: code, pulseId });
  }

  /** @param {Game} game */
  game(game) {
    this.add(game.myRace, game.myToonHandle);
    this.add(game.opponent?.race, game.opponent?.pulseId);
  }

  // The transaction has already committed. A queue outage cannot turn a
  // successful upload into a retry. The periodic source scan repairs misses.
  // A new token also prevents an earlier reader deleting a same-ms update.
  /** @param {{warn:(message:string)=>void}} [logger] */
  async flush(logger) {
    if (!this.queue || !this.keys.size) return;
    const queue = this.queue;
    try {
      const changedAt = new Date(), token = randomUUID();
      const ops = Array.from(this.keys, ([_id, key]) => ({
        updateOne: { filter: { _id }, update: {
          $set: stampVersion({ ...key, changedAt, token }, COLLECTIONS.FINGERPRINT_CHANGES),
        }, upsert: true },
      }));
      this.keys.clear();
      await queue.bulkWrite(ops, { ordered: false, timeoutMS: TIMEOUT_MS });
    } catch {
      try { logger?.warn("fingerprint_changes_deferred"); } catch { /* Diagnostic only. */ }
    }
  }
}

// Reanalysis can correct only one half of a handle/race pair.
// Invalidate the previous seats and the effective patched seats.
/** @param {Queue} db @param {Game|null} previous @param {Game} fields @param {FingerprintChanges} [batch] */
async function markFingerprintUpload(db, previous, fields, batch) {
  if (!db.fingerprintChanges) return;
  const changes = batch || new FingerprintChanges(db);
  if (previous) changes.game(previous);
  changes.add(fields.myRace ?? previous?.myRace, fields.myToonHandle ?? previous?.myToonHandle);
  changes.add(fields["opponent.race"] ?? previous?.opponent?.race,
    fields["opponent.pulseId"] ?? previous?.opponent?.pulseId);
  if (!batch) await changes.flush();
}

/** @param {Queue} db @param {...Game} rows */
async function markFingerprintChanges(db, ...rows) {
  if (!db.fingerprintChanges) return;
  const changes = new FingerprintChanges(db);
  for (const row of rows) changes.game(row);
  await changes.flush();
}

// Used only where a successful change has no in-memory participant
// projection, e.g. resumed aliases or an invalidated backup marker.
/** @param {Queue & {games:import("mongodb").Collection}} db
 * @param {string} userId @param {string[]} gameIds */
async function markFingerprintGames(db, userId, gameIds) {
  if (!db.fingerprintChanges || !gameIds.length || process.env.SC2TOOLS_FINGERPRINT_CATALOG_DISABLED === "1") return;
  try {
    const rows = await db.games.find({ userId, gameId: { $in: gameIds } },
      { projection: { _id: 0, ...FINGERPRINT_SEATS }, timeoutMS: TIMEOUT_MS }).toArray();
    await markFingerprintChanges(db, ...rows);
  } catch { /* The source scan also covers a failed projection. */ }
}

/** A moderation decision covers one character on any race. Only a
 * hard delete without captured participants requires a full rescan.
 * @param {Queue} db @param {string} [pulseId] */
async function markAllFingerprintRaces(db, pulseId) {
  if (!db.fingerprintChanges) return;
  const changes = new FingerprintChanges(db);
  for (const race of ["T", "P", "Z"]) {
    if (pulseId === undefined) changes.keys.set(race + ":*", { race, pulseId: "*" });
    else changes.add(race, pulseId);
  }
  await changes.flush();
}

module.exports = { FINGERPRINT_SEATS, FingerprintChanges, markFingerprintUpload, markFingerprintChanges,
  markFingerprintGames, markAllFingerprintRaces };
