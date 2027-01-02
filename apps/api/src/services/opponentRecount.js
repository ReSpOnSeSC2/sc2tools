"use strict";

const { stampVersion } = require("../db/schemaVersioning");
const { COLLECTIONS } = require("../config/constants");
const { gameWrite } = require("../util/userRevision");
const { isBarcodeName } = require("../util/barcodeName");

/** @param {any} value @returns {number|undefined} */
const numberOf = (value) => (typeof value === "number" ? value : undefined);

/**
 * Stream the selected competitive history into per-opponent counters. A
 * replay correction must read its own pending game update in the transaction.
 *
 * A barcode's row gets only what the replays say of its rating and league.
 * What SC2Pulse gave for a game can be another player's, and on the row
 * nothing tells the two apart. The check of its id brings it its own
 * (opponentCharacterCheck.js).
 * @param {import('../db/connect').DbContext} db
 * @param {string} userId
 * @param {string} [pulseId]
 * @param {import('mongodb').ClientSession} [session]
 * @returns {Promise<Map<string, any>>}
 */
async function competitiveOpponentBuckets(db, userId, pulseId, session) {
  const cursor = db.games.find(
    {
      userId,
      isResumedFromReplay: { $ne: true },
      excluded: { $ne: true },
      _deleted: { $ne: true },
      _deletionPending: { $ne: true },
      "opponent.pulseId": pulseId || { $exists: true, $ne: "" },
    },
    {
      ...(session ? { session } : {}),
      projection: {
        _id: 0,
        gameId: 1,
        date: 1,
        result: 1,
        "opponent.pulseId": 1, "opponent.pulseCharacterId": 1,
        "opponent.displayName": 1, "opponent.race": 1, "opponent.mmr": 1, "opponent.mmrSource": 1,
        "opponent.leagueId": 1, "opponent.leagueLookupAttempted": 1, "opponent.toonHandle": 1, "opponent.opening": 1,
      },
    },
  );
  /** @type {Map<string, any>} */
  const buckets = new Map();
  /** @type {Map<string, {mmr?: number, leagueId?: number}>} */
  const fromReplays = new Map();
  for await (const g of cursor) {
    const opp = g.opponent || {};
    const pulseId = opp.pulseId;
    if (typeof pulseId !== "string" || !pulseId) continue;
    const playedAt = g.date instanceof Date ? g.date : new Date(g.date);
    if (Number.isNaN(playedAt.getTime())) continue;
    const mmr = numberOf(opp.mmr), leagueId = numberOf(opp.leagueId);
    const own = { mmr: opp.mmrSource === "pulse" ? undefined : mmr, leagueId: opp.leagueLookupAttempted === true ? undefined : leagueId };
    let bucket = buckets.get(pulseId);
    if (!bucket) {
      bucket = {
        userId,
        pulseId,
        displayNameSample: opp.displayName || "",
        race: opp.race || "U",
        firstSeen: playedAt,
        lastSeen: playedAt,
        gameCount: 0,
        wins: 0,
        losses: 0,
        openings: /** @type {Record<string, number>} */ ({}),
        mmr,
        leagueId,
        toonHandle: typeof opp.toonHandle === "string" ? opp.toonHandle : undefined,
        pulseCharacterId:
          typeof opp.pulseCharacterId === "string" ? opp.pulseCharacterId : undefined,
      };
      buckets.set(pulseId, bucket);
      fromReplays.set(pulseId, own);
    }
    bucket.gameCount += 1;
    if (g.result === "Victory") bucket.wins += 1;
    else if (g.result === "Defeat") bucket.losses += 1;
    if (playedAt < bucket.firstSeen) bucket.firstSeen = playedAt;
    if (playedAt > bucket.lastSeen) {
      bucket.lastSeen = playedAt;
      if (opp.displayName) bucket.displayNameSample = opp.displayName;
      if (opp.race) bucket.race = opp.race;
      if (mmr !== undefined) bucket.mmr = mmr;
      if (leagueId !== undefined) bucket.leagueId = leagueId;
      const before = fromReplays.get(pulseId);
      fromReplays.set(pulseId, { mmr: own.mmr ?? before?.mmr, leagueId: own.leagueId ?? before?.leagueId });
      if (typeof opp.toonHandle === "string") bucket.toonHandle = opp.toonHandle;
      if (typeof opp.pulseCharacterId === "string") {
        bucket.pulseCharacterId = opp.pulseCharacterId;
      }
    }
    if (opp.opening) {
      const k = String(opp.opening).replace(/[.$ ]/g, "_");
      bucket.openings[k] = (bucket.openings[k] || 0) + 1;
    }
  }
  for (const [pulseId, bucket] of buckets) {
    if (isBarcodeName(bucket.displayNameSample)) Object.assign(bucket, fromReplays.get(pulseId));
  }
  return buckets;
}

class OpponentRecount {
  /** @param {import('../db/connect').DbContext} db
   * @param {Pick<import('../util/userRevision').UserRevision, "run">|null} userRevision */
  constructor(db, userRevision) {
    this.db = db;
    this.userRevision = userRevision;
  }

  /** Only the derived aggregate is replaced or removed. Notes live separately
   * in opponentNotes, keyed by their original identity.
   * @param {string} userId @param {string} pulseId
   * @param {import('mongodb').ClientSession} [session] */
  async recount(userId, pulseId, session) {
    const buckets = await competitiveOpponentBuckets(this.db, userId, pulseId, session);
    const bucket = buckets.get(pulseId);
    const options = session ? { session } : {};
    if (!bucket) {
      await gameWrite(this.userRevision, userId, () => this.db.opponents.deleteOne({ userId, pulseId }, options));
      return;
    }
    const { pulseCharacterId, ...counted } = Object.fromEntries(Object.entries(bucket).filter(([, value]) => value !== undefined));
    await gameWrite(this.userRevision, userId, () => this.db.opponents.updateOne({ userId, pulseId },
      { $set: stampVersion(counted, COLLECTIONS.OPPONENTS) },
      { ...options, upsert: true }));
    // A game does not outweigh an id that SC2Pulse confirmed (opponentCharacterCheck.js).
    if (pulseCharacterId) {
      await gameWrite(this.userRevision, userId, () => this.db.opponents.updateOne(
        { userId, pulseId, pulseIdConfirmedAt: null }, { $set: { pulseCharacterId } }, options));
    }
  }
}

module.exports = { competitiveOpponentBuckets, OpponentRecount };
