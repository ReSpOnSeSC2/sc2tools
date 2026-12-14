"use strict";

const AjvModule = require("ajv");
const Ajv = /** @type {any} */ (AjvModule).default || AjvModule;
const { PLAY_SIGNATURE_SCHEMA, validPlaySignatureSemantics } = require("../validation/playSignature");
const { STATS_GAME_MATCH } = require("../util/gameVisibility");
const { LIMITS } = require("../config/constants");

// Older records never carried myPlaySignature. An atomic absence check
// makes a refresh one-time, even if a desktop sync races a browser import.
const STALE_FINGERPRINT = Object.freeze({
  ...STATS_GAME_MATCH,
  isResumedFromReplay: { $ne: true },
  matchFormat: { $in: ["1v1", null] },
  playerCount: { $in: [2, null] },
  myPlaySignature: { $exists: false },
  "opponent.playSignature.version": { $in: [null, 1, 2, 3] },
});
const toon = { type: "string", maxLength: 64, pattern: "^[0-9]+-S2-[0-9]+-[0-9]+$" };
const race = { enum: ["Terran", "Protoss", "Zerg"] };
const patchFields = {
  gameId: { type: "string", minLength: 1, maxLength: LIMITS.GAME_ID_MAX_LENGTH },
  myToonHandle: toon,
  myRace: race,
  myPlaySignature: PLAY_SIGNATURE_SCHEMA,
  myDisplayName: { type: "string", minLength: 1, maxLength: 80, pattern: "^[^\\u0000-\\u001f\\u007f]+$" },
  playSignatureSha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
  opponent: {
    type: "object", additionalProperties: false, required: ["toonHandle", "race", "playSignature"],
    properties: { toonHandle: toon, race, playSignature: PLAY_SIGNATURE_SCHEMA },
  },
};
// Keep this deliberately below the 256 KiB JSON parser limit and independent
// of the large replay ingest lane. No build logs, notes or replay blobs.
const validate = new Ajv().compile({
  type: "object", additionalProperties: false, required: ["games"],
  properties: {
    games: {
      type: "array", minItems: 1, maxItems: 8,
      items: { type: "object", additionalProperties: false, required: Object.keys(patchFields), properties: patchFields },
    },
  },
});

/** @param {Record<string, any>} body */
function validFingerprintRefresh(body) {
  if (!validate(body)) return false;
  const ids = new Set();
  for (const row of body.games) {
    if (ids.has(row.gameId) || row.myToonHandle === row.opponent.toonHandle || !row.myDisplayName.trim()) return false;
    for (const signature of [row.myPlaySignature, row.opponent.playSignature]) {
      if (signature.version !== 3 || !signature.actions?.flow || !validPlaySignatureSemantics(signature)) return false;
    }
    ids.add(row.gameId);
  }
  return true;
}

/** Never create a game, change its owner or relink either participant.
 * Literal expressions protect names or decoded build tokens starting with '$'.
 * @param {string} userId @param {Record<string, any>} row */
function fingerprintRefreshOperation(userId, row) {
  const hash = { $in: [null, row.playSignatureSha256] };
  return { updateOne: {
    filter: {
      ...STALE_FINGERPRINT, userId, gameId: row.gameId,
      myToonHandle: row.myToonHandle, myRace: row.myRace,
      "opponent.race": row.opponent.race,
      "opponent.toonHandle": { $in: [null, row.opponent.toonHandle] },
      "opponent.pulseId": row.opponent.toonHandle,
      "replayFile.sha256": hash, playSignatureSha256: hash,
    },
    update: [{ $set: {
      myPlaySignature: { $literal: row.myPlaySignature },
      myDisplayName: { $ifNull: ["$myDisplayName", { $literal: row.myDisplayName.trim() }] },
      playSignatureSha256: { $literal: row.playSignatureSha256 },
      "opponent.playSignature": { $cond: [
        { $isArray: "$opponent.playSignature.actions.flow" },
        "$opponent.playSignature", { $literal: row.opponent.playSignature },
      ] },
    } }],
    upsert: false,
  } };
}

module.exports = { STALE_FINGERPRINT, validFingerprintRefresh, fingerprintRefreshOperation };
