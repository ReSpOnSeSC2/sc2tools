"use strict";

const { stampVersion } = require("../db/schemaVersioning");
const { COLLECTIONS } = require("../config/constants");

const TOON = /^\d+-S2-\d+-\d+$/;
const UNNAMED = "Unnamed player";
// What an entry was found by while it had that for a name.
const STAND_INS = ["unnamed player", "unnamed", "player"];
const CID = /^[1-9]\d{0,19}$/;

/** @param {any} row @returns {string} */
const nameOf = (row) => String(row.revealedName || row.displayName || row.displayNameSample || "").slice(0, 80);

/** What a player is found by: each whole name, and the words in it. @param {unknown[]} names @returns {string[]} */
const searchNamesOf = (names) => [...new Set(names.flatMap((name) => {
  const text = typeof name === "string" ? name.trim().toLowerCase() : "";
  return text ? [text, ...text.split(/\s+/)] : [];
}))];

/** Stable public character metadata only; never copy tenant statistics or notes. @param {any} row */
function playerIdentity(row) {
  const toonHandle = TOON.test(row.toonHandle || "") ? row.toonHandle : TOON.test(row.pulseId || "") ? row.pulseId : null;
  const pulseCharacterId = CID.test(String(row.pulseCharacterId || "")) ? String(row.pulseCharacterId) : null;
  if (!toonHandle && !pulseCharacterId) return null;
  const displayName = nameOf(row) || UNNAMED;
  return { key: toonHandle ? `toon:${toonHandle}` : `pulse:${pulseCharacterId}`, pulseId: toonHandle || pulseCharacterId, pulseCharacterId, toonHandle, displayName, race: row.race || null, region: row.region || null };
}

/** @param {any} row @returns {string[]} */
function exactKeys(row) {
  const identity = playerIdentity(row);
  return identity ? [identity.toonHandle && `toon:${identity.toonHandle}`, identity.pulseCharacterId && `pulse:${identity.pulseCharacterId}`].filter(Boolean) : [];
}

/** Indexed autocomplete over real saved characters, including characters without Pulse data. */
class PlayerIdentityDirectory {
  /** @param {import('../db/connect').DbContext} db */
  constructor(db) {
    this.db = db;
    this.col = db.playerIdentityDirectory;
    this.refreshedAt = 0;
    this.refreshPromise = null;
  }

  /** @param {any} row */
  async record(row) {
    const write = this.writeFor(row);
    if (write) await this.col.bulkWrite([write], { ordered: false });
  }

  /** @param {any} row @param {boolean} [mayRename] @returns {import('mongodb').AnyBulkWriteOperation|null} */
  writeFor(row, mayRename = true) {
    const identity = playerIdentity(row);
    if (!identity) return null;
    const names = searchNamesOf([nameOf(row), row.displayNameSample, row.displayName, row.revealedName, row.pastedName]);
    // A channel seed often knows only a toon. It must not erase a CID/race
    // previously learned from an actual replay or Pulse response. Nor does
    // a row without a name erase the name.
    const { displayName, ...known } = identity, named = mayRename && nameOf(row) ? { $set: { displayName } } : { $setOnInsert: { displayName } };
    const pastedName = row.pastedName || null;
    const set = stampVersion(Object.fromEntries(Object.entries({ ...known, pastedName, updatedAt: new Date() }).filter(([, value]) => value !== null)), COLLECTIONS.PLAYER_IDENTITY_DIRECTORY);
    return { updateOne: { filter: { key: identity.key }, update: { ...named, $set: { ...set, ...named.$set }, $addToSet: { searchNames: { $each: names }, identityKeys: { $each: exactKeys(identity) } } }, upsert: true } };
  }

  /**
   * The writes for a row. Until names were kept above, a row without one put
   * "Unnamed player" on the entry, and its words. They go with the first name.
   *
   * @param {any} row @param {boolean} [mayRename] whether the row's name takes the place of another one on the entry
   * @returns {import('mongodb').AnyBulkWriteOperation[]}
   */
  writesFor(row, mayRename = true) {
    const write = this.writeFor(row, mayRename), displayName = nameOf(row), words = searchNamesOf([displayName, row.displayNameSample]);
    if (!write || words.length === 0) return write ? [write] : [];
    const key = playerIdentity(row)?.key, pulled = STAND_INS.filter((word) => !words.includes(word));
    return [
      write, { updateOne: { filter: { key, displayName: UNNAMED }, update: { $set: { displayName } } } },
      { updateOne: { filter: { key, searchNames: STAND_INS[0] }, update: /** @type {any} */ ({ $pullAll: { searchNames: pulled } }) } },
    ];
  }

  /** Stream the initial backfill, then only changed source rows. No full player list in memory. */
  async ensureFresh() {
    if (Date.now() - this.refreshedAt < 60_000) return;
    if (!this.refreshPromise) this.refreshPromise = this.refresh().finally(() => { this.refreshPromise = null; });
    await this.refreshPromise;
  }

  async refresh() {
    const start = Date.now();
    if (!this.refreshedAt) {
      const checkpoint = await this.col.findOne({ key: "__directory_sync" });
      if (checkpoint?.completedAt instanceof Date) this.refreshedAt = checkpoint.completedAt.getTime();
    }
    const since = this.refreshedAt ? new Date(this.refreshedAt - 60_000) : null;
    const sources = [
      { col: this.db.opponents, time: "lastSeen", mayRename: true },
      // It has no nicknames, and each check of a barcode writes it. So it names only who has no entry yet.
      { col: this.db.pulseAccounts, time: "updatedAt", mayRename: false },
    ];
    for (const { col, time, mayRename } of sources) {
      if (!col) continue;
      const cursor = col.find(since ? { [time]: { $gte: since } } : {}, { projection: { pulseId: 1, pulseCharacterId: 1, toonHandle: 1, displayNameSample: 1, revealedName: 1, race: 1, region: 1 } }).sort({ [time]: 1 }).batchSize(500);
      /** @type {import('mongodb').AnyBulkWriteOperation[]} */
      let writes = [];
      for await (const row of cursor) {
        writes.push(...this.writesFor(row, mayRename));
        // Ordered writes preserve the newest name when several users have
        // encountered the same character, with bounded memory/network trips.
        if (writes.length >= 500) { await this.col.bulkWrite(writes); writes = []; }
      }
      if (writes.length) await this.col.bulkWrite(writes);
    }
    if (this.db.playerChannels) {
      /** @type {import('mongodb').AnyBulkWriteOperation[]} */
      let channelWrites = [];
      for await (const row of this.db.playerChannels.find({ removed: { $ne: true }, ...(since ? { updatedAt: { $gte: since } } : {}) })) {
        const name = row.source === "self" ? row.approvedDisplayName : row.displayName;
        const keys = row.source === "self" ? row.approvedIdentityKeys || [] : row.identityKeys || [];
        if (!name) continue;
        for (const key of keys) {
          if (key.startsWith("toon:")) channelWrites.push(...this.writesFor({ toonHandle: key.slice(5), displayName: name }));
          else if (key.startsWith("pulse:")) channelWrites.push(...this.writesFor({ pulseCharacterId: key.slice(6), displayName: name }));
          if (channelWrites.length >= 500) { await this.col.bulkWrite(channelWrites); channelWrites = []; }
        }
      }
      if (channelWrites.length) await this.col.bulkWrite(channelWrites);
    }
    await this.col.updateOne({ key: "__directory_sync" }, { $set: { completedAt: new Date(start) } }, { upsert: true });
    this.refreshedAt = start;
  }

  /** @param {any} q @param {any} cursor */
  async search(q, cursor) {
    if (typeof q !== "string" || q.trim().length < 2 || q.length > 80) return { items: [], nextCursor: null };
    await this.ensureFresh();
    const term = q.trim().toLowerCase();
    const after = typeof cursor === "string" && cursor.length < 150 ? cursor : "";
    const query = TOON.test(q.trim()) || CID.test(q.trim())
      ? { identityKeys: TOON.test(q.trim()) ? `toon:${q.trim()}` : `pulse:${q.trim()}` }
      : { searchNames: { $elemMatch: { $gte: term, $lt: `${term}\uffff` } } };
    const rows = await this.col.find({ ...query, ...(after ? { key: { $gt: after } } : {}) }, { projection: { _id: 0, key: 1, pulseId: 1, pulseCharacterId: 1, toonHandle: 1, displayName: 1, race: 1, region: 1 }, maxTimeMS: 5000 }).sort({ key: 1 }).limit(21).toArray();
    const items = await this.withNames(rows.slice(0, 20));
    return { items: items.map((row) => ({ pulseCharacterId: null, toonHandle: null, race: null, region: null, ...row })), nextCursor: rows.length > 20 ? rows[19].key : null };
  }

  /** @param {any} key */
  async get(key) {
    if (typeof key !== "string" || key.length > 100) return null;
    await this.ensureFresh();
    const row = await this.col.findOne({ key }, { projection: { _id: 0, key: 1, pulseId: 1, pulseCharacterId: 1, toonHandle: 1, displayName: 1, race: 1, region: 1 } });
    return row && (await this.withNames([row]))[0];
  }

  /**
   * The entries with the names they had lost. Until names were kept above, a
   * row without one replaced its player's name with "Unnamed player". The row
   * of the newest meeting still has it.
   *
   * @param {any[]} entries @returns {Promise<any[]>}
   */
  async withNames(entries) {
    const handles = entries.filter((entry) => entry.displayName === UNNAMED && entry.toonHandle).map((entry) => entry.toonHandle);
    if (handles.length === 0) return entries;
    const output = { pulseId: "$pulseId", displayNameSample: "$displayNameSample", revealedName: "$revealedName" };
    const rows = await this.db.opponents.aggregate([
      { $match: { pulseId: { $in: handles }, displayNameSample: { $type: "string", $ne: "" } } },
      { $group: { _id: "$pulseId", newest: { $top: { sortBy: { lastSeen: -1 }, output } } } },
    ], { maxTimeMS: 5000 }).toArray();
    const named = new Map(rows.map(({ _id, newest }) => [_id, newest]));
    const writes = rows.flatMap(({ newest }) => this.writesFor(newest));
    if (writes.length > 0) await this.col.bulkWrite(writes);
    return entries.map((entry) => (named.has(entry.toonHandle) && entry.displayName === UNNAMED ? { ...entry, displayName: nameOf(named.get(entry.toonHandle)) } : entry));
  }
}

/**
 * The names a handle has: those it was met under, by any player, and those
 * of its channel entries.
 *
 * @param {any} db @param {string} handle @returns {Promise<string[]>}
 */
async function ownNamesOf(db, handle) {
  const key = `toon:${handle}`, projection = { _id: 0, source: 1, displayName: 1, approvedDisplayName: 1, approvedIdentityKeys: 1 };
  const [entries, ...met] = await Promise.all([
    db.playerChannels.find({ identityKeys: key, removed: { $ne: true } }, { projection }).toArray(),
    db.opponents.distinct("displayNameSample", { pulseId: handle }),
    db.games.distinct("opponent.displayName", { "opponent.pulseId": handle }),
    db.pulseAccounts.distinct("displayNameSample", { toonHandle: handle }),
  ]);
  const listed = entries.filter((/** @type {any} */ entry) => entry.source !== "self" || entry.approvedIdentityKeys?.includes(key));
  return [...met.flat(), ...listed.map((/** @type {any} */ entry) => (entry.source === "self" ? entry.approvedDisplayName : entry.displayName))];
}

/**
 * @typedef {{ id?: string, nickname?: string }} Said what SC2Pulse said of a row: whose its handle is, ``""`` for
 *   nobody's, and nothing where it was not asked by the handle; and the nickname it gives, ``""`` for none
 */

/** Whether SC2Pulse gives another nickname than the row has. @param {any} row @param {Said} said */
const isRenamed = (row, { nickname }) => typeof nickname === "string" && nickname !== (row.revealedName || "");

/**
 * What to change on a handle's entry so that it says what SC2Pulse said.
 *
 * @param {any} db @param {string} handle @param {any} entry @param {any} row @param {Said} said
 * @returns {Promise<any[]>} the updates, in their order
 */
async function updatesFor(db, handle, entry, row, said) {
  const { id, nickname } = said, isAnswered = typeof id === "string", words = entry.searchNames || [];
  const updates = [], keys = id ? [`toon:${handle}`, `pulse:${id}`] : [`toon:${handle}`];
  const isMixed = (entry.identityKeys || []).some((/** @type {string} */ known) => !keys.includes(known));
  if (isAnswered && (isMixed || (entry.pulseCharacterId || "") !== id)) {
    updates.push(id ? { $set: { pulseCharacterId: id, identityKeys: keys } } : { $set: { identityKeys: keys }, $unset: { pulseCharacterId: "" } });
  }
  // The entry does not say where a name came from, and no row may have it any more. So with SC2Pulse's word on the
  // handle every one goes that is not known to be the handle's own. Without that word only the row's nickname does.
  const doubted = isAnswered ? [entry.displayName, ...words] : row.revealedName ? [nameOf(row)] : [];
  const sure = [row.displayNameSample, nickname, entry.pastedName], sureWords = searchNamesOf(sure);
  if (searchNamesOf(doubted).some((word) => !sureWords.includes(word))) {
    const names = [...await ownNamesOf(db, handle), ...sure], own = searchNamesOf(names);
    const pulled = searchNamesOf(doubted).filter((word) => !own.includes(word));
    if (pulled.length > 0) updates.push({ $pullAll: { searchNames: pulled } });
    if (doubted.includes(entry.displayName) && !names.includes(entry.displayName)) {
      updates.push({ $set: { displayName: nameOf({ ...row, revealedName: nickname }) || UNNAMED } });
    }
  }
  const given = nameOf({ revealedName: nickname }), added = searchNamesOf([given]).filter((word) => !words.includes(word));
  if (given && (entry.displayName !== given || added.length > 0)) {
    updates.push({ $set: { displayName: given }, $addToSet: { searchNames: { $each: added } } });
  }
  return updates;
}

/**
 * Put right what the player search says of a handle, once SC2Pulse said
 * whose it is, or gives another nickname for the row's id. An entry gathers
 * what the rows of all players say, also another player's id and name. It
 * reads a row again only once its player is met again, and by itself it
 * forgets nothing, not even what a deleted row said.
 *
 * After SC2Pulse's word on the handle the entry has that id alone, the
 * nickname SC2Pulse gives now, the in-game name of a profile somebody
 * pasted, and no other name that is not known to be the handle's. Without
 * that word only the nickname the row had is replaced. An uploaded id is
 * nobody's word, so nothing is taken away for an upload that brings another.
 *
 * Example: ``settleInSearch(db, row, { id: "9001", nickname: "" }, logger)``
 * takes the id "9002" and the name "Ember Fall" off a barcode that had them
 * from another player.
 *
 * @param {any} db the whole database, which callers type as the part they use
 * @param {any} row the row as it was
 * @param {Said} said
 * @param {{ warn: Function }} logger what SC2Pulse said stands also when the search cannot be written
 */
async function settleInSearch(db, row, said, logger) {
  const handle = playerIdentity(row)?.toonHandle, key = `toon:${handle}`;
  if (!handle || (typeof said.id !== "string" && !isRenamed(row, said))) return;
  try {
    const projection = { _id: 0, displayName: 1, searchNames: 1, identityKeys: 1, pulseCharacterId: 1, pastedName: 1 };
    const entry = await db.playerIdentityDirectory.findOne({ key }, { projection });
    const updates = entry ? await updatesFor(db, handle, entry, row, said) : [];
    if (updates.length > 0) await db.playerIdentityDirectory.bulkWrite(updates.map((update) => ({ updateOne: { filter: { key }, update } })));
  } catch (err) {
    logger.warn({ err }, "player_search_not_settled");
  }
}

module.exports = { PlayerIdentityDirectory, playerIdentity, exactKeys, settleInSearch };
