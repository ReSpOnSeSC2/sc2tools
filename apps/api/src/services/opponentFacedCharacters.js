"use strict";

const { INGEST_PROVENANCE } = require("../config/constants");

/** @typedef {import("mongodb").Collection} Games */

const TOON = /^\d+-S2-\d+-\d+$/;
// These reads can only widen an exclusion. Each one follows an index and is
// bounded. A slow or failed read leaves the comparison as it is without it.
const READ_MS = 1500;
// Games of one character read from each seat. Any beyond this count as before.
const SEAT_GAMES = 2048;
// The caller's newest uploads of any kind show which characters they play
// right now. An older character of theirs can still be suggested.
const OWN_UPLOADS = 64;

/** The distinct values of one field after a bounded, indexed read.
 * @param {Games} games @param {Record<string, unknown>[]} stages @param {string} field
 * @param {string|Record<string, number>} hint @returns {Promise<unknown[]>} */
async function distinct(games, stages, field, hint) {
  const rows = await games.aggregate([...stages, { $group: { _id: "$" + field } }],
    { hint, maxTimeMS: READ_MS }).toArray();
  return rows.map(row => row._id);
}

/**
 * Add to `faced` the characters that cannot be the player behind a barcode:
 * everyone who sat opposite it in a visible game, and the characters the
 * caller plays. The race either side played does not matter, and neither does
 * whether the game has gameplay data. The race-specific comparison read sees
 * only same-race games with a usable play signature, and it knows the caller
 * only from earlier games against this barcode.
 *
 * This never rejects and never removes an entry. It writes nothing.
 * Example: await facedCharacters(db.games, MATCHABLE_GAME, "1-S2-1-7", faced, userId)
 * adds "1-S2-1-9" when that character once played against 1-S2-1-7.
 * @param {Games} games @param {object} visible the shared filter for eligible 1v1 games
 * @param {string} pulseId @param {Set<string>} faced @param {string} [ownerId]
 * @returns {Promise<void>}
 */
async function facedCharacters(games, visible, pulseId, faced, ownerId) {
  const uploaded = { ...visible, userId: { $type: "string", $ne: "" } };
  const reads = await Promise.allSettled([
    distinct(games, [{ $match: { ...uploaded, "opponent.pulseId": pulseId } }, { $limit: SEAT_GAMES }],
      "myToonHandle", { "opponent.pulseId": 1, userId: 1, date: -1 }),
    // The uploader's own handle has an index only where a name was recorded.
    distinct(games, [{ $match: { ...uploaded, myToonHandle: pulseId, myDisplayName: { $exists: true } } },
      { $limit: SEAT_GAMES }], "opponent.pulseId", "games_name_history_player"),
    // Only replays the caller's own desktop app sent. An imported pack can
    // hold other people's games. The app can misread one too: a replay of
    // somebody else in its folder, whose handle an earlier import had already
    // tied to the caller, leaves that player out for this caller alone.
    ownerId ? distinct(games, [{ $match: { userId: ownerId } }, { $sort: { date: -1 } }, { $limit: OWN_UPLOADS },
      { $match: { ...visible, ingestSource: INGEST_PROVENANCE.SOURCE_AGENT } }], "myToonHandle", { userId: 1, date: -1 }) : [],
  ]);
  for (const read of reads) {
    if (read.status !== "fulfilled") continue;
    for (const id of read.value) {
      if (typeof id === "string" && id !== pulseId && TOON.test(id)) faced.add(id);
    }
  }
}

module.exports = { facedCharacters };
