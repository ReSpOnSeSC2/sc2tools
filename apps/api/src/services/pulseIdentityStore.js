"use strict";

/**
 * PulseIdentityStore — where the account-record cache keeps its answers.
 *
 * An answer lives in the ``identity`` field of the character's row in
 * ``pulse_character_links`` and nowhere else. This store alone writes that
 * field, and writes no other. Besides this store only accountStanding.js
 * reads it, so the account and pro linkage the Opponents tab, the overlay
 * and the public channel lookup read from the same rows is exactly what it
 * was before this cache existed.
 *
 * What is kept is the least that explains a barcode: the character's
 * current name, the name part of the account's BattleTag (never its
 * number), a pro nickname, a few ladder numbers, and the same for the
 * account's other characters. For an account SC2Pulse withholds none of it
 * is kept. Names are personal, so none is served after ``MAX_AGE_MS``, and
 * jobs/pulseBackfillJob.js removes them from the database then.
 *
 * Beside the answer a row says whose the character is: ``accountId``, and
 * ``kin``, the handles of every character SC2Pulse has listed on the
 * account. ``withheldAt`` is when SC2Pulse last said that it withholds the
 * account; only a later list of the account without a flag clears it. All
 * three stay when SC2Pulse takes an answer back. They are never shown:
 * accountStanding.js needs them, so that a removed profile, or a withheld
 * account, keeps counting for every character of the account.
 *
 * A database failure never throws into a request: a failed read is "no
 * rows", a failed write is asked for again next time.
 */

const { COLLECTIONS } = require("../config/constants");
const { stampVersion } = require("../db/schemaVersioning");
const { TOON_RE, TAG_KINDS } = require("./pulseCharacterRecords");

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_AGE_MS = 30 * DAY_MS;
// Characters kept for one account, most played first.
const MAX_ROSTER = 24;
const NOOP_LOGGER = { warn: () => {} };

/**
 * The answer for an account SC2Pulse withholds: that it does, and nothing
 * more. It names every field an answer has, so it is also the list of what
 * is written, and of what is cleared when SC2Pulse takes an answer back.
 */
const WITHHELD = Object.freeze({
  accountTag: /** @type {const} */ ("hidden"), name: null, accountName: null, proNickname: null,
  games: null, ratingMax: null, ratingNow: null, leagueMax: null, race: null, roster: null, rosterAt: null,
});
const ANSWER_FIELDS = /** @type {(keyof typeof WITHHELD)[]} */ (Object.keys(WITHHELD));

/**
 * @typedef {import("./pulseCharacterRecords").CharacterRecord} CharacterRecord
 * @typedef {{
 *   pulseCharacterId: string, toonHandle: string|null, name: string|null,
 *   games: number|null, ratingMax: number|null, ratingNow: number|null, leagueMax: number|null, race: string|null,
 * }} RosterEntry
 * @typedef {Omit<CharacterRecord, "toonHandle"> & {
 *   toonHandle: string,
 *   roster: RosterEntry[]|null,
 *   rosterAt: Date|null,
 *   kin: string[],
 *   withheldAt: Date|null,
 *   checkedAt: Date,
 * }} IdentityRecord ``roster`` is the account's other characters: ``[]`` when SC2Pulse lists none,
 *   ``null`` when they are not known (not asked yet, withheld, or SC2Pulse could not list them)
 */

class PulseIdentityStore {
  /**
   * @param {import('mongodb').Collection} collection the shared ``pulse_character_links`` collection
   * @param {{now?: () => number, logger?: {warn: Function}}} [opts]
   */
  constructor(collection, opts = {}) {
    if (!collection) throw new Error("PulseIdentityStore: collection required");
    this.col = collection;
    this.now = opts.now || (() => Date.now());
    this.logger = opts.logger || NOOP_LOGGER;
  }

  /**
   * Stored answers for the handles, none older than ``MAX_AGE_MS``, and
   * none at all when they cannot be read. When two rows hold one handle
   * the newer answer wins.
   *
   * @param {string[]} handles
   * @returns {Promise<Map<string, IdentityRecord>>}
   */
  async read(handles) {
    /** @type {Map<string, IdentityRecord>} */
    const found = new Map();
    /** @type {any[]} */
    let rows = [];
    try {
      rows = await this.col.find(
        { "identity.toonHandle": { $in: handles } },
        { projection: { _id: 0, pulseCharacterId: 1, identity: 1 }, maxTimeMS: 4000 },
      ).limit(handles.length * 2 + 16).toArray();
    } catch (err) {
      this.logger.warn({ err: String(err) }, "pulse_identity_cache_read_failed");
    }
    for (const row of rows) {
      const record = recordFromRow(row);
      if (!record || this.now() - record.checkedAt.getTime() >= MAX_AGE_MS) continue;
      if (record.rosterAt && this.now() - record.rosterAt.getTime() >= MAX_AGE_MS) {
        record.roster = null;
        record.rosterAt = null;
      }
      const prior = found.get(record.toonHandle);
      if (!prior || prior.checkedAt < record.checkedAt) found.set(record.toonHandle, record);
    }
    return found;
  }

  /**
   * Keep fresh answers, and clear the stored answer of every handle that
   * SC2Pulse no longer returns or now returns under another character id.
   *
   * @param {IdentityRecord[]} records
   * @param {string[]} gone handles SC2Pulse answered for with nothing
   * @returns {Promise<void>}
   */
  async save(records, gone) {
    /** @type {import('mongodb').AnyBulkWriteOperation[]} */
    const writes = records.map((record) => {
      const { pulseCharacterId, toonHandle, accountId, checkedAt } = record;
      return { updateOne: {
        filter: { pulseCharacterId },
        update: {
          $setOnInsert: stampVersion({ pulseCharacterId }, COLLECTIONS.PULSE_CHARACTER_LINKS),
          $set: {
            "identity.toonHandle": toonHandle, "identity.accountId": accountId, "identity.at": checkedAt, ...answerOf(record),
            ...(record.withheldAt ? { "identity.withheldAt": record.withheldAt } : {}),
          },
        },
        upsert: true,
      } };
    });
    writes.push({ updateMany: {
      filter: {
        "identity.toonHandle": { $in: [...gone, ...records.map((record) => record.toonHandle)] },
        pulseCharacterId: { $nin: records.map((record) => record.pulseCharacterId) },
      },
      update: {
        $set: { "identity.at": new Date(this.now()) },
        $unset: Object.fromEntries(ANSWER_FIELDS.map((field) => [`identity.${field}`, ""])),
      },
    } });
    await this._write(writes);
  }

  /**
   * Keep what listing its account added to each answer: the other
   * characters, or that SC2Pulse withholds one of them.
   *
   * @param {IdentityRecord[]} records answers that are stored already
   * @returns {Promise<void>}
   */
  async saveListed(records) {
    if (records.length === 0) return;
    await this._write(records.map((record) => ({ updateOne: {
      // Only onto the answer it was listed for, never one another request put in its place.
      filter: { pulseCharacterId: record.pulseCharacterId, "identity.at": record.checkedAt },
      update: {
        $set: { ...answerOf(record), "identity.withheldAt": record.withheldAt }, $addToSet: { "identity.kin": { $each: record.kin } },
      },
    } })));
  }

  /**
   * Remove everything kept for a character that was last asked about more
   * than ``MAX_AGE_MS`` ago, and every list of characters that is as old. A
   * row that holds nothing else goes entirely; one with SC2Pulse linkage
   * (written by other services, always with ``fetchedAt``) keeps that.
   *
   * @returns {Promise<void>}
   */
  async forgetOld() {
    const cutoff = new Date(this.now() - MAX_AGE_MS);
    const old = { "identity.at": { $lt: cutoff } };
    const options = { maxTimeMS: 3000 };
    try {
      await this.col.deleteMany({ ...old, fetchedAt: { $exists: false } }, options);
      await this.col.updateMany(old, { $unset: { identity: "" } }, options);
      await this.col.updateMany(
        { "identity.rosterAt": { $lt: cutoff } }, { $unset: { "identity.roster": "", "identity.rosterAt": "" } }, options,
      );
    } catch (err) {
      this.logger.warn({ err: String(err) }, "pulse_identity_cache_forget_failed");
    }
  }

  /** @private @param {import('mongodb').AnyBulkWriteOperation[]} writes */
  async _write(writes) {
    try {
      await this.col.bulkWrite(writes, { ordered: false });
    } catch (err) {
      this.logger.warn({ err: String(err), count: writes.length }, "pulse_identity_cache_write_failed");
    }
  }
}

/** The answer part of a record, by its path in the row. @param {IdentityRecord} record */
function answerOf(record) {
  return Object.fromEntries(ANSWER_FIELDS.map((field) => [`identity.${field}`, record[field]]));
}

/** @param {unknown} value @returns {string|null} */
const text = (value) => (typeof value === "string" && value ? value : null);
/** @param {unknown} value @returns {number|null} */
const whole = (value) => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null);

/**
 * A stored row as a record, or ``null`` when it holds no usable answer.
 * Every field is re-read defensively: the row is shared storage.
 *
 * @param {any} row
 * @returns {IdentityRecord|null}
 */
function recordFromRow(row) {
  const identity = row && row.identity;
  const toonHandle = identity && text(identity.toonHandle);
  if (!toonHandle || !TOON_RE.test(toonHandle) || !(identity.at instanceof Date) || !text(row.pulseCharacterId)) return null;
  // An answer always says what kind of name the account has. Without one it was cleared.
  if (!TAG_KINDS.includes(identity.accountTag)) return null;
  const whose = {
    pulseCharacterId: row.pulseCharacterId, toonHandle, accountId: text(identity.accountId),
    kin: Array.isArray(identity.kin) ? identity.kin.filter(text) : [], checkedAt: identity.at,
    withheldAt: identity.withheldAt instanceof Date ? identity.withheldAt : null,
  };
  if (identity.accountTag === WITHHELD.accountTag) return { ...whose, ...WITHHELD };
  const listed = Array.isArray(identity.roster) && identity.rosterAt instanceof Date;
  return {
    ...whose,
    accountTag: identity.accountTag,
    name: text(identity.name),
    accountName: identity.accountTag === "readable" ? text(identity.accountName) : null,
    proNickname: text(identity.proNickname),
    games: whole(identity.games),
    ratingMax: whole(identity.ratingMax),
    ratingNow: whole(identity.ratingNow),
    leagueMax: whole(identity.leagueMax),
    race: text(identity.race),
    roster: listed ? identity.roster.slice(0, MAX_ROSTER).flatMap((/** @type {any} */ entry) => rosterEntryFromRow(entry) || []) : null,
    rosterAt: listed ? identity.rosterAt : null,
  };
}

/** @param {any} entry @returns {RosterEntry|null} */
function rosterEntryFromRow(entry) {
  const pulseCharacterId = entry && text(entry.pulseCharacterId);
  if (!pulseCharacterId) return null;
  return {
    pulseCharacterId, toonHandle: text(entry.toonHandle), name: text(entry.name),
    games: whole(entry.games), ratingMax: whole(entry.ratingMax),
    ratingNow: whole(entry.ratingNow), leagueMax: whole(entry.leagueMax), race: text(entry.race),
  };
}

module.exports = { PulseIdentityStore, MAX_AGE_MS, MAX_ROSTER, WITHHELD, __internal: { recordFromRow } };
