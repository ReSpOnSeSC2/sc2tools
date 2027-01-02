"use strict";

const { stampVersion } = require("../db/schemaVersioning");
const { COLLECTIONS } = require("../config/constants");
const { gameWrite } = require("../util/userRevision");
const { isBarcodeName } = require("../util/barcodeName");

/** What of a barcode's row decides, beside the games, what they change on it. */
const ROW_FIELDS = ["mmr", "mmrFetchedAt", "leagueId", "pulseCharacterId", "pulseIdConfirmedAt"];
const PROJECTION = { _id: 0, ...Object.fromEntries(ROW_FIELDS.map((field) => [field, 1])) };
const MAX_TRIES = 3;

/** @typedef {{mmr: Set<number|undefined>, leagueId: Set<number|undefined>}} Stored */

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
 * @returns {Promise<Map<string, any>>} a barcode's bucket names in ``older`` the fields that are from a game before its
 *   newest, and has in ``stored`` every rating and league that one of the games has, also those SC2Pulse gave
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
  /** @type {Map<string, Record<string, {value: number, at: Date}>>} the newest of each that a replay says itself */
  const fromReplays = new Map();
  /** @type {Map<string, Stored>} */
  const stored = new Map();
  for await (const g of cursor) {
    const opp = g.opponent || {};
    const pulseId = opp.pulseId;
    if (typeof pulseId !== "string" || !pulseId) continue;
    const playedAt = g.date instanceof Date ? g.date : new Date(g.date);
    if (Number.isNaN(playedAt.getTime())) continue;
    const mmr = numberOf(opp.mmr), leagueId = numberOf(opp.leagueId);
    const own = { mmr: opp.mmrSource === "pulse" ? undefined : mmr, leagueId: opp.leagueLookupAttempted === true ? undefined : leagueId };
    const said = fromReplays.get(pulseId) ?? {};
    for (const [field, value] of Object.entries(own)) {
      if (value !== undefined && !(said[field]?.at > playedAt)) said[field] = { value, at: playedAt };
    }
    fromReplays.set(pulseId, said);
    const all = stored.get(pulseId) ?? { mmr: new Set(), leagueId: new Set() };
    stored.set(pulseId, { mmr: all.mmr.add(mmr), leagueId: all.leagueId.add(leagueId) });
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
    if (!isBarcodeName(bucket.displayNameSample)) continue;
    const said = fromReplays.get(pulseId) ?? {}, older = Object.keys(said).filter((field) => said[field].at < bucket.lastSeen);
    Object.assign(bucket, { mmr: said.mmr?.value, leagueId: said.leagueId?.value, older, stored: stored.get(pulseId) });
  }
  return buckets;
}

/**
 * The rating and league a barcode's row gets when its games are counted
 * again. The newest game's replay decides. Where that says none, the row
 * keeps a rating SC2Pulse gave for the id it keeps, and what one of the games
 * still has. Anything else came from a game that is hidden, deleted or
 * another player's by now: the newest replay that says one decides then.
 *
 * @param {any} row as it is, or null for a new one @param {any} bucket @param {boolean} isLosingId
 * @returns {Record<string, number|null>} what to change
 */
function ratingsOf(row, { older, stored, ...said }, isLosingId) {
  /** @type {Record<string, number|null>} */
  const set = {};
  for (const field of /** @type {const} */ (["mmr", "leagueId"])) {
    const has = row?.[field] ?? null, next = said[field] ?? null;
    const isFetched = field === "mmr" && Boolean(row?.mmrFetchedAt);
    const isKept = has !== null && (isFetched ? !isLosingId : stored[field].has(has));
    if (next !== has && (!isKept || (next !== null && !older.includes(field)))) set[field] = next;
  }
  return set;
}

/**
 * What the games change on the row beside its counters. A game does not
 * outweigh an id that SC2Pulse confirmed (opponentCharacterCheck.js). One
 * that goes takes along what came with it.
 *
 * @param {any} row a barcode's as it is, null for a new one, and undefined for a readable name @param {any} bucket
 * @returns {Record<string, any>}
 */
function changesOf(row, bucket) {
  const { pulseCharacterId, stored } = bucket;
  const isTaken = Boolean(pulseCharacterId) && pulseCharacterId !== row?.pulseCharacterId && !row?.pulseIdConfirmedAt;
  const isLosingId = isTaken && Boolean(row?.pulseCharacterId);
  return {
    ...(stored ? ratingsOf(row, bucket, isLosingId) : {}),
    ...(isLosingId ? { revealedName: "", mmrFetchedAt: null, revealedNameCheckedAt: null } : {}),
    ...(isTaken ? { pulseCharacterId } : {}),
  };
}

class OpponentRecount {
  /** @param {import('../db/connect').DbContext} db
   * @param {Pick<import('../util/userRevision').UserRevision, "run">|null} userRevision */
  constructor(db, userRevision) {
    this.db = db;
    this.userRevision = userRevision;
  }

  /** Only the derived aggregate is replaced or removed. Notes live separately
   * in opponentNotes, keyed by their original identity. When another request
   * changes a barcode's row meanwhile, all is read and counted again.
   * @param {string} userId @param {string} pulseId
   * @param {import('mongodb').ClientSession} [session] */
  async recount(userId, pulseId, session) {
    for (let tries = 0; tries < MAX_TRIES; tries += 1) if (await this._count(userId, pulseId, session)) return;
  }

  /** @private @param {string} userId @param {string} pulseId @param {import('mongodb').ClientSession} [session]
   * @returns {Promise<boolean>} false when a barcode's row was no longer as it was read */
  async _count(userId, pulseId, session) {
    const buckets = await competitiveOpponentBuckets(this.db, userId, pulseId, session);
    const bucket = buckets.get(pulseId);
    const options = session ? { session } : {};
    if (!bucket) {
      await gameWrite(this.userRevision, userId, () => this.db.opponents.deleteOne({ userId, pulseId }, options));
      return true;
    }
    const { stored, ...counted } = Object.fromEntries(Object.entries(bucket).filter(([, value]) => value !== undefined));
    const row = stored && await this.db.opponents.findOne({ userId, pulseId }, { ...options, projection: PROJECTION });
    for (const field of ["pulseCharacterId", ...(stored ? ["older", "mmr", "leagueId"] : [])]) delete counted[field];
    await gameWrite(this.userRevision, userId, () => this.db.opponents.updateOne({ userId, pulseId },
      { $set: stampVersion(counted, COLLECTIONS.OPPONENTS) }, { ...options, upsert: true }));
    const changes = changesOf(row, bucket);
    if (Object.keys(changes).length === 0) return true;
    // An id and its rating change in one step, and only on the row they were decided for.
    const asRead = Object.fromEntries((stored ? ROW_FIELDS : ["pulseIdConfirmedAt"]).map((field) => [field, row?.[field] ?? null]));
    const { matchedCount } = await gameWrite(this.userRevision, userId, () => this.db.opponents.updateOne({ userId, pulseId, ...asRead }, { $set: changes }, options));
    return matchedCount > 0 || !stored;
  }
}

module.exports = { competitiveOpponentBuckets, OpponentRecount };
