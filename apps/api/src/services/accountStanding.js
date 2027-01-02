"use strict";

/**
 * accountStanding — two rules that hold for a whole Battle.net account,
 * not for one character of it:
 *
 *   - removed: when one character of an account was removed after a report,
 *     nothing is shown about the others either
 *   - hidden: when SC2Pulse withholds an account, nothing SC2Pulse said
 *     about it is shown
 *
 * The account record, the rematch hint, the names beside the gameplay
 * comparison, and the channels and recordings of a player all ask here, so
 * that one of them cannot withhold what another still shows.
 *
 * An account's characters are the ones the database already knows. A row of
 * ``pulse_character_links`` can say twice whose its character is, and that
 * SC2Pulse withholds the account: in the older link record
 * (pulseCharacterLinks.js), and in the account record's ``identity`` field,
 * which also holds the handle of every character SC2Pulse has listed on the
 * account (pulseIdentityStore.js). So a handle without a row of its own is
 * found on the list of another character. Nothing is requested: a character
 * that no row and no list names cannot be taken into account.
 *
 * The older record is asked for again after a week at the latest when its
 * character is met. What either of them says about withholding ends after a
 * month, like the rest of what is remembered here: SC2Pulse has not said it
 * again since.
 */

const { removedProfiles } = require("./communityFingerprints");
const { TOON_RE } = require("./pulseCharacterRecords");

const READ_MAX_TIME_MS = 2000;
const MARK_TTL_MS = 30 * 24 * 60 * 60 * 1000;
// A lookup asks about the characters first and lists their accounts a few seconds later (pulseIdentityCache.js).
const SAME_LOOKUP_MS = 60 * 1000;
const ROW_FIELDS = {
  _id: 0, pulseCharacterId: 1, toonHandle: 1, accountId: 1, pastAccountId: 1, pastToonHandle: 1, withheldAt: 1, fetchedAt: 1,
  "identity.toonHandle": 1, "identity.accountId": 1, "identity.accountTag": 1, "identity.kin": 1,
  "identity.withheldAt": 1, "identity.rosterAt": 1, "identity.at": 1,
};

/**
 * @typedef {Pick<import("../db/connect").DbContext, "communityReports"|"pulseCharacterLinks"|"pulseAccounts">} Database
 * @typedef {import("./pulseIdentityStore").IdentityRecord} IdentityRecord
 * @typedef {{accountId: string|null, at: number}} Said something SC2Pulse said about an account, and when
 * @typedef {{
 *   id: string|null, handles: string[], accounts: string[], placedAt: number, askedAt: number,
 *   kin: string[], marks: Said[], lists: Said[],
 * }} Known what one row says, or one record just read: its character id and handles, the ids of its account, when
 *   SC2Pulse last put the character on an account, when it was last asked anything about either, the handles listed
 *   on the account, that SC2Pulse withholds the account, and that it listed it whole without withholding anything
 * @typedef {{handles: string[], known: Known[]}} Player the handles and the rows a player is known by
 */

/**
 * Which of the handles are on an account with a removed character, and
 * which are on an account SC2Pulse withholds.
 *
 * It throws when any of its reads fails. Show nothing then.
 *
 * Example: ``accountStanding(db, ["2-S2-1-5550001"])`` →
 * ``{removed: Set(1) {"2-S2-1-5550001"}, hidden: Set(0) {}}`` after another
 * character of that account was removed.
 *
 * @param {Database} db
 * @param {string[]} handles
 * @param {Map<string, IdentityRecord>} [fresh] account records just read. They count beside the stored
 *   rows, which a failed write can have left behind
 * @returns {Promise<{removed: Set<string>, hidden: Set<string>}>}
 */
async function accountStanding(db, handles, fresh = new Map()) {
  const standings = await standingsOf(db, handles.map((handle) => ({ handles: [handle], known: [] })), [...fresh.values()].map(fromRecord));
  /** @param {"removed"|"hidden"} rule */
  const handlesUnder = (rule) => new Set(handles.filter((_handle, index) => standings[index][rule]));
  return { removed: handlesUnder("removed"), hidden: handlesUnder("hidden") };
}

/**
 * Both rules for each player, over every account that one of the player's
 * handles or rows is on.
 *
 * @param {Database} db @param {Player[]} players @param {Known[]} [fresh]
 * @returns {Promise<{removed: boolean, hidden: boolean}[]>} one for each player
 */
async function standingsOf(db, players, fresh = []) {
  const handles = texts(players.flatMap((player) => player.handles));
  const own = groupBy([...handles.length === 0 ? [] : await ownRows(db, handles), ...fresh], charactersOf);
  const mine = players.map((player) => [...player.known, ...player.handles.flatMap((handle) => own.get(handle) || [])]);
  const accountIds = texts(mine.flat().flatMap((known) => known.accounts));
  const mates = groupBy(accountIds.length === 0 ? [] : await linkRows(db,
    ["accountId", "pastAccountId", "identity.accountId"].map((field) => ({ [field]: { $in: accountIds } }))), (known) => known.accounts);
  const all = mine.map((rows) => [...rows, ...rows.flatMap((known) => known.accounts.flatMap((id) => mates.get(id) || []))]);
  const characters = all.map((rows, index) => texts([...players[index].handles, ...rows.flatMap(charactersOf)]));
  const asked = texts(characters.flat());
  const removed = asked.length === 0 ? new Set() : await removedProfiles(db, asked);
  return players.map((player, index) => ({
    removed: characters[index].some((character) => removed.has(character)),
    hidden: isWithheld(all[index], accountsOf(player, mine[index])),
  }));
}

/**
 * The accounts of a player whose withholding counts: those the player's own
 * rows name. The record of another character keeps every handle it ever
 * listed, so the player can be on it from an account that character has left
 * since. Until SC2Pulse is asked about the player again, nobody knows which
 * of them moved, and a doubt must hide. So such a record counts while
 * anything in it is newer than SC2Pulse's last word on the account of the
 * very handle it lists. A list of the player's own account is no such word:
 * the player can be missing from it.
 *
 * @param {Player} player @param {Known[]} rows the player's own, and the others that list the player @returns {string[]}
 */
function accountsOf(player, rows) {
  const own = rows.filter((known) => player.known.includes(known) || known.handles.some((handle) => player.handles.includes(handle)));
  const newer = player.handles.flatMap((handle) => {
    const placedAt = Math.max(0, ...rows.filter((known) => known.handles.includes(handle)).map((known) => known.placedAt));
    return rows.filter((known) => known.kin.includes(handle) && known.askedAt > placedAt);
  });
  return texts([...own, ...newer].flatMap((known) => known.accounts));
}

/**
 * Whether SC2Pulse withholds one of a player's accounts. The row of a
 * character that left one of them for another account can have a mark about
 * that other one, which says nothing about the player. A list is kept only
 * for an account none of which is withheld, so it outdates every older mark
 * of the same account.
 *
 * @param {Known[]} rows the player's own, and the others about the accounts
 * @param {string[]} accounts
 */
function isWithheld(rows, accounts) {
  const lists = rows.flatMap((known) => known.lists);
  return rows.some((known) => known.marks.some((mark) => (
    (mark.accountId === null || accounts.includes(mark.accountId))
    && !lists.some((list) => list.accountId === mark.accountId && list.at >= mark.at)
  )));
}

/**
 * Through which players' accounts nothing may be said: one of the account's
 * characters was removed, or SC2Pulse withholds the account. Nobody can be
 * vouched for when that cannot be read, so it is all of them then.
 *
 * Example: ``withheldAccounts(db, [[{ toonHandle: "2-S2-1-5550001" }], [{ pulseCharacterId: "640001" }]])``
 * → ``[true, false]``.
 *
 * @param {Database} db
 * @param {{toonHandle?: string|null, pulseCharacterId?: string|null}[][]} players the characters each player is
 *   known by. A SC2Pulse id stands for its own row and for every handle on record for it
 * @returns {Promise<boolean[]>} one for each player
 */
async function withheldAccounts(db, players) {
  return readWithheldAccounts(db, players).catch(() => players.map(() => true));
}

/**
 * The same answer for a caller that will ask again: it throws when it
 * cannot be read.
 *
 * @param {Database} db @param {Parameters<typeof withheldAccounts>[1]} players @returns {Promise<boolean[]>}
 */
async function readWithheldAccounts(db, players) {
  const ids = texts(players.flat().map((character) => character.pulseCharacterId));
  const [rows, handles] = ids.length === 0 ? [[], new Map()] : await Promise.all([
    linkRows(db, [{ pulseCharacterId: { $in: ids } }]), handlesById(db, ids.map((pulseCharacterId) => ({ pulseCharacterId }))),
  ]);
  const byId = groupBy(rows, (known) => texts([known.id]));
  const standings = await standingsOf(db, players.map((characters) => {
    const known = characters.flatMap(({ pulseCharacterId }) => byId.get(pulseCharacterId || "") || []);
    return { known, handles: texts([
      ...known.flatMap((row) => row.handles),
      ...characters.flatMap(({ toonHandle, pulseCharacterId }) => [toonHandle, ...(handles.get(pulseCharacterId || "") || [])]),
    ]) };
  }));
  return standings.map(({ removed, hidden }) => removed || hidden);
}

/**
 * The rows about the handles themselves, and the records that list one of
 * them. A link row written before handles were stored has only a character
 * id, which ``pulse_accounts`` may know.
 *
 * @param {Database} db @param {string[]} handles @returns {Promise<Known[]>}
 */
async function ownRows(db, handles) {
  const ids = await db.pulseAccounts.find({ toonHandle: { $in: handles }, pulseCharacterId: { $type: "string" } }, {
    projection: { _id: 0, pulseCharacterId: 1 }, maxTimeMS: READ_MAX_TIME_MS,
  }).toArray();
  return linkRows(db, [
    { toonHandle: { $in: handles } }, { "identity.toonHandle": { $in: handles } }, { "identity.kin": { $in: handles } },
    // The index on the account finds the few rows that remember one.
    { pastAccountId: { $exists: true }, pastToonHandle: { $in: handles } },
    { pulseCharacterId: { $in: ids.map((row) => row.pulseCharacterId) }, toonHandle: null },
  ]);
}

/** @param {Database} db @param {Record<string, any>[]} filters @returns {Promise<Known[]>} */
async function linkRows(db, filters) {
  const rows = await db.pulseCharacterLinks.find({ $or: filters }, {
    projection: ROW_FIELDS, maxTimeMS: READ_MAX_TIME_MS,
  }).toArray();
  // An account record always holds its handle. An older row can be about any of
  // the handles on record for its id, and a doubt must hide, so all of them count.
  const handles = await handlesById(db, rows.filter((row) => !row.identity?.toonHandle && !row.pastToonHandle));
  return rows.map((row) => fromRow(row, handles.get(row.pulseCharacterId)));
}

/**
 * The handles ``pulse_accounts`` knows for older link rows that hold just a
 * SC2Pulse character id. One id can have several: the search by name that
 * was used before could give a player's id to a namesake. A rating kept for
 * an id alone is stored under ``cid:<id>``, which is nobody's handle.
 *
 * @param {Pick<Database, "pulseAccounts">} db @param {Record<string, any>[]} rows
 * @returns {Promise<Map<string, string[]>>} by character id
 */
async function handlesById(db, rows) {
  /** @type {Map<string, string[]>} */
  const handles = new Map();
  const ids = rows.filter((row) => !row.toonHandle).map((row) => row.pulseCharacterId).filter(Boolean);
  if (!ids.length) return handles;
  const accounts = await db.pulseAccounts.find({ pulseCharacterId: { $in: ids } }, {
    projection: { _id: 0, pulseCharacterId: 1, toonHandle: 1 }, maxTimeMS: READ_MAX_TIME_MS,
  }).toArray();
  for (const { pulseCharacterId, toonHandle } of accounts) {
    if (TOON_RE.test(toonHandle)) handles.set(pulseCharacterId, [...(handles.get(pulseCharacterId) || []), toonHandle]);
  }
  return handles;
}

/**
 * Add the handle to older link rows that lack it, when exactly one is known.
 *
 * @param {Pick<Database, "pulseAccounts">} db @param {Record<string, any>[]} rows changed in place
 */
async function fillMissingHandles(db, rows) {
  const handles = await handlesById(db, rows);
  for (const row of rows) {
    const known = handles.get(row.pulseCharacterId) || [];
    if (known.length === 1) row.toonHandle ||= known[0];
  }
}

const texts = (/** @type {unknown[]} */ values) => /** @type {string[]} */ ([...new Set(values)]
  .filter((value) => typeof value === "string" && value));

/** @param {Record<string, any>} row @param {string[]} [older] handles on record for its id @returns {Known} */
function fromRow({ pulseCharacterId, toonHandle, accountId, pastAccountId, pastToonHandle, withheldAt, fetchedAt, identity }, older = []) {
  /** @param {unknown} id @param {unknown} at @returns {Said[]} */
  const said = (id, at) => (at instanceof Date ? [{ accountId: texts([id])[0] || null, at: at.getTime() }] : []);
  /** @param {unknown[]} dates @returns {number} */
  const newest = (...dates) => Math.max(0, ...dates.map((at) => (at instanceof Date ? at.getTime() : 0)));
  const marks = [...said(accountId || pastAccountId, withheldAt), ...said(identity?.accountId, identity?.withheldAt)];
  return {
    id: pulseCharacterId || null,
    handles: texts([toonHandle, pastToonHandle, identity?.toonHandle, ...older]),
    accounts: texts([accountId, pastAccountId, identity?.accountId]),
    // Once SC2Pulse does not know the character, the link half has no account, and the other one lost its answer.
    placedAt: newest(accountId && fetchedAt, identity?.accountTag && identity.accountId && identity.at),
    // A list that came with the answer is no newer than what the same lookup said about the characters on it.
    askedAt: newest(fetchedAt, identity?.at, ...[identity?.rosterAt, identity?.withheldAt].filter((at) => newest(at) > newest(identity?.at) + SAME_LOOKUP_MS)),
    kin: Array.isArray(identity?.kin) ? texts(identity.kin) : [],
    marks: marks.filter((mark) => Date.now() - mark.at < MARK_TTL_MS),
    lists: said(identity?.accountId, identity?.rosterAt),
  };
}

/** @param {IdentityRecord} record @returns {Known} */
const fromRecord = (record) => fromRow({ pulseCharacterId: record.pulseCharacterId, identity: { ...record, at: record.checkedAt } });

/** Every character a row or a record is about. @param {Known} known */
const charactersOf = (known) => [...known.handles, ...known.kin];

/**
 * The entries by each of their keys: the handles, or the account ids.
 *
 * @param {Known[]} all @param {(known: Known) => string[]} keysOf @returns {Map<string, Known[]>}
 */
function groupBy(all, keysOf) {
  /** @type {Map<string, Known[]>} */
  const groups = new Map();
  for (const known of all) {
    for (const key of new Set(keysOf(known))) {
      const group = groups.get(key);
      if (group) group.push(known);
      else groups.set(key, [known]);
    }
  }
  return groups;
}

module.exports = { accountStanding, withheldAccounts, readWithheldAccounts, fillMissingHandles };
