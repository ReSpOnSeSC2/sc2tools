"use strict";

const { stampVersion } = require("../db/schemaVersioning");
const { COLLECTIONS } = require("../config/constants");

const TOON = /^\d+-S2-\d+-\d+$/;
const UNNAMED = "Unnamed player";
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

  /** @param {any} row @returns {import('mongodb').AnyBulkWriteOperation|null} */
  writeFor(row) {
    const identity = playerIdentity(row);
    if (!identity) return null;
    const names = searchNamesOf([nameOf(row), row.displayNameSample, row.displayName, row.revealedName]);
    // A channel seed often knows only a toon. It must not erase a CID/race
    // previously learned from an actual replay or Pulse response. Nor does
    // a row without a name erase the name.
    const { displayName, ...known } = identity, named = nameOf(row) ? { $set: { displayName } } : { $setOnInsert: { displayName } };
    const set = stampVersion(Object.fromEntries(Object.entries({ ...known, updatedAt: new Date() }).filter(([, value]) => value !== null)), COLLECTIONS.PLAYER_IDENTITY_DIRECTORY);
    return { updateOne: { filter: { key: identity.key }, update: { ...named, $set: { ...set, ...named.$set }, $addToSet: { searchNames: { $each: names }, identityKeys: { $each: exactKeys(identity) } } }, upsert: true } };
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
      { col: this.db.opponents, time: "lastSeen" },
      { col: this.db.pulseAccounts, time: "updatedAt" },
    ];
    for (const { col, time } of sources) {
      if (!col) continue;
      const cursor = col.find(since ? { [time]: { $gte: since } } : {}, { projection: { pulseId: 1, pulseCharacterId: 1, toonHandle: 1, displayNameSample: 1, revealedName: 1, race: 1, region: 1 } }).sort({ [time]: 1 }).batchSize(500);
      /** @type {import('mongodb').AnyBulkWriteOperation[]} */
      let writes = [];
      for await (const row of cursor) {
        const write = this.writeFor(row);
        if (write) writes.push(write);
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
          const write = key.startsWith("toon:") ? this.writeFor({ toonHandle: key.slice(5), displayName: name }) : key.startsWith("pulse:") ? this.writeFor({ pulseCharacterId: key.slice(6), displayName: name }) : null;
          if (write) channelWrites.push(write);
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
    /** @type {import('mongodb').AnyBulkWriteOperation[]} */
    const writes = rows.flatMap(({ newest }) => {
      const write = this.writeFor(newest), words = searchNamesOf([newest.displayNameSample, newest.revealedName]);
      const pulled = searchNamesOf([UNNAMED]).filter((word) => !words.includes(word));
      return write ? [write, { updateOne: { filter: { key: `toon:${newest.pulseId}` }, update: /** @type {any} */ ({ $pullAll: { searchNames: pulled } }) } }] : [];
    });
    if (writes.length > 0) await this.col.bulkWrite(writes);
    return entries.map((entry) => (named.has(entry.toonHandle) && entry.displayName === UNNAMED ? { ...entry, displayName: nameOf(named.get(entry.toonHandle)) } : entry));
  }
}

/**
 * The names a handle has: those it was met under and those of its channel
 * entries.
 *
 * @param {any} db @param {string} handle @returns {Promise<string[]>}
 */
async function ownNamesOf(db, handle) {
  const key = `toon:${handle}`, projection = { _id: 0, source: 1, displayName: 1, approvedDisplayName: 1 };
  const [met, listed] = await Promise.all([
    db.opponents.distinct("displayNameSample", { pulseId: handle }),
    db.playerChannels.find({ removed: { $ne: true }, $or: [{ source: { $ne: "self" }, identityKeys: key }, { source: "self", approvedIdentityKeys: key }] }, { projection }).toArray(),
  ]);
  return [...met, ...listed.map((/** @type {any} */ row) => (row.source === "self" ? row.approvedDisplayName : row.displayName))];
}

/**
 * Make the search offer a handle under its own id and names alone, once its
 * row gets an id or loses a name. Others had been another player's, or
 * SC2Pulse keeps the name to itself now. The search reads a row again only
 * once its player is met again, and never forgets by itself what a row said
 * that was rebuilt or deleted since.
 *
 * @param {any} db the whole database, which callers type as the part they use
 * @param {any} row the row as it was
 * @param {Record<string, any>} set what changes on it
 */
async function withdrawFromSearch(db, row, set) {
  const handle = playerIdentity(row)?.toonHandle, key = `toon:${handle}`, hasId = typeof set.pulseCharacterId === "string";
  const lost = row.revealedName && typeof set.revealedName === "string" && set.revealedName !== row.revealedName ? String(row.revealedName).slice(0, 80) : null;
  if (!handle || (!hasId && !lost)) return;
  const entry = await db.playerIdentityDirectory.findOne({ key }, { projection: { _id: 0, displayName: 1, identityKeys: 1, pulseCharacterId: 1 } });
  if (!entry) return;
  /** @type {import('mongodb').AnyBulkWriteOperation[]} */
  const writes = [];
  const own = hasId ? set.pulseCharacterId : entry.pulseCharacterId, keys = own ? [key, `pulse:${own}`] : [key];
  const othersKeys = (entry.identityKeys || []).filter((/** @type {string} */ known) => !keys.includes(known));
  if (othersKeys.length > 0 || (entry.pulseCharacterId || "") !== (own || "")) {
    writes.push({ updateOne: { filter: { key }, update: own ? { $set: { pulseCharacterId: own, identityKeys: keys } } : { $set: { identityKeys: keys }, $unset: { pulseCharacterId: "" } } } });
  }
  if (lost || othersKeys.length > 0) {
    // The name that the search shows came with an id, unless the handle was met under it. So did words that the
    // players with those ids are found by.
    const shown = othersKeys.length > 0 && entry.displayName !== UNNAMED ? entry.displayName : null;
    const theirs = await db.playerIdentityDirectory.distinct("searchNames", { key: { $ne: key }, identityKeys: { $in: othersKeys } });
    const names = [...await ownNamesOf(db, handle), row.displayNameSample, set.displayNameSample, set.revealedName], words = searchNamesOf(names);
    const others = [lost, shown].filter((name) => name && !names.includes(name));
    const pulled = [...searchNamesOf(others), ...theirs].filter((word) => !words.includes(word));
    if (pulled.length > 0) writes.push({ updateOne: { filter: { key }, update: /** @type {any} */ ({ $pullAll: { searchNames: pulled } }) } });
    if (others.includes(entry.displayName)) writes.push({ updateOne: { filter: { key }, update: { $set: { displayName: nameOf({ ...row, ...set }) || UNNAMED } } } });
  }
  if (writes.length > 0) await db.playerIdentityDirectory.bulkWrite(writes);
}

module.exports = { PlayerIdentityDirectory, playerIdentity, exactKeys, withdrawFromSearch };
