"use strict";

/**
 * OpponentAccountRecordService — what is on record about the Battle.net
 * account behind one of the caller's barcode opponents.
 *
 * A barcode hides a name, not an account. Every replay carries the
 * opponent's exact Battle.net handle, and for that handle SC2Pulse lists a
 * community-maintained pro profile, the character's current name, the name
 * of the Battle.net account and the account's other characters. This
 * service reads those facts, adds the readable names the same character
 * carried in uploaded replays, and returns each one with its source.
 *
 * It gives facts, not a verdict: an account can be shared and a name can
 * change. ``label`` is only the one name a list has room for.
 *
 * Boundaries:
 *   - only the caller's own opponent rows, and only rows whose replay name
 *     is a barcode; no lookup is made for any other row
 *   - nothing is written: not the caller's rows, not ``revealedName``, not
 *     the player-identity directory. What is shown here never stops or
 *     changes the gameplay comparison
 *   - a profile removed after a report shows nothing, and neither does any
 *     character on the same account (accountStanding.js)
 *   - an account SC2Pulse withholds shows nothing from SC2Pulse
 */

const { accountStanding } = require("./accountStanding");
const { removedProfiles } = require("./communityFingerprints");
const { nameHistory, nameHistories } = require("./opponentPreviousName");
const { PulseIdentityCache } = require("./pulseIdentityCache");
const { WITHHELD } = require("./pulseIdentityStore");
const { TOON_RE } = require("./pulseCharacterRecords");
const { isBarcodeName, readablePlayerName, shownPlayerName, BARCODE_OR_BLANK_RE } = require("../util/barcodeName");
const { RecentMap } = require("../util/recentMap");
const { regionFromToonHandle } = require("../util/regionFromToonHandle");

// The newest barcode opponents a list call labels.
const MAX_LABEL_ROWS = 1000;
// Rows read to find them: blank names and named pros are skipped in code.
const MAX_SCANNED_ROWS = 2000;
// Rows SC2Pulse names weakly or not at all get their replay names read: this
// many a call, remembered for an hour so that the next call goes on from there.
const MAX_SEEN_NAME_ROWS = 96;
const SEEN_NAME_TTL_MS = 60 * 60 * 1000;
const MAX_SEEN_NAMES = 8;
// Another character on the account names the row only when the caller has
// played it, it is ranked this season, or it has at least this many games.
const MIN_LABEL_GAMES = 30;

/**
 * @typedef {import("./pulseIdentityCache").IdentityRecord} IdentityRecord
 * @typedef {Pick<import("./pulseIdentityCache").PulseIdentityCache, "lookup">} IdentityLookup
 * @typedef {Pick<import("../db/connect").DbContext,
 *   "opponents"|"games"|"communityReports"|"pulseCharacterLinks"|"pulseAccounts">} Database
 * @typedef {"pro"|"character"|"current_name"|"seen_name"|"account"} LabelSource
 * @typedef {{name: string, source: LabelSource}} Label
 * @typedef {{name: string, games: number, lastSeen: string}} SeenName
 * @typedef {{
 *   name: string, region: string|null, race: string|null, games: number|null,
 *   rating: number|null, ratingMax: number|null, leagueMax: number|null, pulseId?: string, yourGames?: number,
 * }} AccountCharacter ``rating`` is this season's: null means not ranked this season
 * @typedef {{
 *   pro: string|null,
 *   currentName: string|null,
 *   account: {kind: "readable"|"barcode"|"placeholder"|"hidden"|"none", name: string|null},
 *   charactersListed: boolean,
 *   characters: AccountCharacter[],
 *   unnamedCharacters: number,
 * }} AccountFacts ``charactersListed: false`` means the account's other characters are not known
 *   (withheld, not listed yet, or SC2Pulse could not list them), which is not "there are none"
 * @typedef {{status: "not_barcode"|"unsupported"|"withheld"}
 *   | {status: "unknown_character"|"unavailable", label: Label|null, seenNames: SeenName[], seenNamesIncomplete: boolean}
 *   | (AccountFacts & {status: "ready", checkedAt: string, partial: boolean, label: Label|null,
 *       seenNames: SeenName[], seenNamesIncomplete: boolean})} AccountRecord
 */

class OpponentAccountRecordService {
  /**
   * @param {Database} db
   * @param {{identityCache: IdentityLookup, now?: () => number}} deps
   */
  constructor(db, deps) {
    if (!deps || !deps.identityCache) throw new Error("OpponentAccountRecordService: identityCache required");
    this.db = db;
    this.identityCache = deps.identityCache;
    /** @type {RecentMap<string|null>} the newest replay name of each handle read for a list, or null */
    this.seenNames = new RecentMap({ ttlMs: SEEN_NAME_TTL_MS, now: deps.now });
    /** @type {Map<string, Promise<AccountRecord|null>>} records being read now, by caller and opponent */
    this.reading = new Map();
  }

  /**
   * The account record for one of the caller's opponents, or ``null``
   * when the opponent is not the caller's.
   *
   * Example: ``recordFor("user_1", "2-S2-1-5550001")`` →
   * ``{status: "ready", label: {name: "Zephyr", source: "pro"}, …}``.
   *
   * One page asks for a record twice, for its own card and for the ladder
   * context. Calls that overlap share one read, so SC2Pulse is asked once.
   *
   * @param {string} userId
   * @param {string} pulseId the opponent row's Battle.net handle
   * @returns {Promise<AccountRecord|null>}
   */
  recordFor(userId, pulseId) {
    const key = `${userId} ${pulseId}`;
    const reading = this.reading.get(key)
      || this._readRecord(userId, pulseId).finally(() => { this.reading.delete(key); });
    this.reading.set(key, reading);
    return reading;
  }

  /**
   * @private
   * @param {string} userId
   * @param {string} pulseId
   * @returns {Promise<AccountRecord|null>}
   */
  async _readRecord(userId, pulseId) {
    const row = await this.db.opponents.findOne(
      { userId, pulseId },
      { projection: { _id: 0, pulseId: 1, displayNameSample: 1 }, maxTimeMS: 2000 },
    );
    if (!row) return null;
    if (!isBarcodeName(row.displayNameSample)) return { status: "not_barcode" };
    if (!TOON_RE.test(pulseId)) return { status: "unsupported" };
    if ((await removedProfiles(this.db, [pulseId])).has(pulseId)) return { status: "withheld" };
    const [lookup, history] = await Promise.all([
      this.identityCache.lookup([pulseId], { roster: true }),
      nameHistory(this.db, pulseId, row.displayNameSample),
    ]);
    // A removal covers the whole account, also one SC2Pulse cannot list now.
    const { removed, hidden } = await accountStanding(this.db, [pulseId], lookup.records);
    if (removed.size) return { status: "withheld" };
    const seenNames = history.names.slice(0, MAX_SEEN_NAMES).map(({ name, games, lastSeen }) => ({ name, games, lastSeen }));
    const seen = { seenNames, seenNamesIncomplete: history.incomplete };
    const record = lookup.records.get(pulseId);
    if (!record) {
      return { status: lookup.partial ? "unavailable" : "unknown_character", label: labelOf(null, seen.seenNames), ...seen };
    }
    const faced = await this._faced(userId, siblingHandles([record]));
    const facts = factsOf(hidden.size ? { ...record, ...WITHHELD } : record, faced);
    return {
      status: "ready",
      checkedAt: record.checkedAt.toISOString(),
      // Whether asking again soon can add something.
      partial: lookup.partial,
      label: labelOf(facts, seen.seenNames),
      ...facts,
      ...seen,
    };
  }

  /**
   * One name, with its source, for each of the caller's newest barcode
   * opponents that has one. Rows a pro profile already names are left out.
   *
   * Example: ``labelsFor("user_1")`` →
   * ``{labels: {"2-S2-1-5550001": {name: "Smurf", source: "character"}}, partial: false}``.
   *
   * ``partial: true`` means some rows are still to be looked up, on
   * SC2Pulse or in uploaded replays, and a later call will label more.
   * Everything already known is served from a cache, so repeating the
   * call converges.
   *
   * @param {string} userId
   * @returns {Promise<{labels: Record<string, Label>, partial: boolean}>}
   */
  async labelsFor(userId) {
    const newest = await this._barcodeRows(userId);
    /** @type {Record<string, Label>} */
    const labels = {};
    if (newest.length === 0) return { labels, partial: false };
    const removed = await removedProfiles(this.db, newest);
    const wanted = newest.filter((handle) => !removed.has(handle));
    const lookup = await this.identityCache.lookup(wanted, { roster: true });
    const [standing, faced] = await Promise.all([
      accountStanding(this.db, wanted, lookup.records),
      this._faced(userId, siblingHandles(lookup.records.values())),
    ]);
    // Rows a replay name could label better: no name yet, or only the account's.
    const weak = [];
    for (const handle of wanted) {
      if (standing.removed.has(handle)) continue;
      const record = standing.hidden.has(handle) ? undefined : lookup.records.get(handle);
      const label = record ? labelOf(factsOf(record, faced), []) : null;
      if (label) labels[handle] = label;
      if (!label || label.source === "account") weak.push(handle);
    }
    const unread = weak.filter((handle) => !this.seenNames.has(handle));
    const { histories } = await nameHistories(this.db, unread.slice(0, MAX_SEEN_NAME_ROWS));
    for (const [handle, names] of histories) this.seenNames.set(handle, names[0]?.name ?? null);
    for (const handle of weak) {
      const name = this.seenNames.get(handle);
      if (name) labels[handle] = { name, source: "seen_name" };
    }
    return { labels, partial: lookup.partial || weak.some((handle) => !this.seenNames.has(handle)) };
  }

  /**
   * The Battle.net handles of the caller's barcode opponents, newest
   * first, at most ``MAX_LABEL_ROWS``. Older rows get no label in a list;
   * their dossier still shows the record.
   *
   * @private
   * @param {string} userId
   * @returns {Promise<string[]>}
   */
  async _barcodeRows(userId) {
    const rows = await this.db.opponents.find(
      { userId, displayNameSample: { $regex: BARCODE_OR_BLANK_RE } },
      { projection: { _id: 0, pulseId: 1, displayNameSample: 1, revealedName: 1 }, maxTimeMS: 3000 },
    ).sort({ lastSeen: -1 }).hint({ userId: 1, lastSeen: -1 }).limit(MAX_SCANNED_ROWS).toArray();
    const handles = [];
    for (const row of rows) {
      // The database filter cannot normalise a name; this is the real test.
      if (!isBarcodeName(row.displayNameSample) || readablePlayerName(row.revealedName)) continue;
      if (typeof row.pulseId === "string" && TOON_RE.test(row.pulseId)) handles.push(row.pulseId);
    }
    return handles.slice(0, MAX_LABEL_ROWS);
  }

  /**
   * How many games the caller has against each of the handles they have
   * an opponent row for.
   *
   * @private
   * @param {string} userId
   * @param {string[]} handles
   * @returns {Promise<Map<string, number>>}
   */
  async _faced(userId, handles) {
    /** @type {Map<string, number>} */
    const faced = new Map();
    if (handles.length === 0) return faced;
    const rows = await this.db.opponents.find(
      { userId, pulseId: { $in: handles } },
      { projection: { _id: 0, pulseId: 1, gameCount: 1 }, maxTimeMS: 2000 },
    ).toArray();
    for (const row of rows) faced.set(row.pulseId, typeof row.gameCount === "number" && row.gameCount > 0 ? row.gameCount : 0);
    return faced;
  }
}

/**
 * The Battle.net handles of every other character on the records' accounts.
 *
 * @param {Iterable<IdentityRecord>} records
 * @returns {string[]}
 */
function siblingHandles(records) {
  const handles = new Set();
  for (const record of records) {
    for (const other of record.roster || []) if (other.toonHandle) handles.add(other.toonHandle);
  }
  return [...handles];
}

/**
 * What a record supports, each fact under its own name.
 *
 * Nothing SC2Pulse says is given before the account's characters are
 * listed, the character's own current name included: until then it cannot
 * be checked whether one of them was removed. The record of an account that
 * SC2Pulse withholds has no list, so it gives nothing at all.
 *
 * @param {IdentityRecord} record
 * @param {Map<string, number>} faced the caller's games against each handle they have a row for
 * @returns {AccountFacts}
 */
function factsOf(record, faced) {
  const listed = record.roster !== null;
  /** @type {AccountCharacter[]} */
  const characters = [];
  let unnamedCharacters = 0;
  for (const other of record.roster || []) {
    const { toonHandle } = other;
    const name = shownPlayerName(other.name);
    // Without its handle a character cannot be checked against removed profiles.
    if (!toonHandle || !name) {
      unnamedCharacters += 1;
      continue;
    }
    const yourGames = faced.get(toonHandle);
    characters.push({
      name, region: regionFromToonHandle(toonHandle), race: other.race, games: other.games,
      rating: other.ratingNow, ratingMax: other.ratingMax, leagueMax: other.leagueMax,
      // A handle is given only for a character the caller has played.
      ...(yourGames !== undefined ? { pulseId: toonHandle, yourGames } : {}),
    });
  }
  // Ones the caller has played first, then ones ranked this season, then most played.
  characters.sort((a, b) => (b.yourGames ?? -1) - (a.yourGames ?? -1)
    || Number(b.rating !== null) - Number(a.rating !== null)
    || (b.games ?? 0) - (a.games ?? 0) || a.name.localeCompare(b.name));
  return {
    pro: listed ? shownPlayerName(record.proNickname) : null,
    currentName: listed ? shownPlayerName(record.name) : null,
    account: {
      kind: listed || record.accountTag === "hidden" ? record.accountTag : "none",
      name: listed ? shownPlayerName(record.accountName) : null,
    },
    charactersListed: listed,
    characters,
    unnamedCharacters,
  };
}

/**
 * The one name a list has room for, strongest statement first:
 *   1. a pro profile on the account
 *   2. the character's own current name: no "one account, one person"
 *      assumption is needed for it
 *   3. another character on the account, when it is one the caller has
 *      played, is ranked this season or has ``MIN_LABEL_GAMES`` games
 *   4. a name the character carried in a replay
 *   5. the account's own name, which is often not a name the player uses
 *      in games and can be shared by several accounts
 *
 * @param {AccountFacts|null} facts
 * @param {SeenName[]} seenNames newest first
 * @returns {Label|null}
 */
function labelOf(facts, seenNames) {
  if (facts && facts.pro) return { name: facts.pro, source: "pro" };
  if (facts && facts.currentName) return { name: facts.currentName, source: "current_name" };
  const other = facts && facts.characters.find((character) => character.yourGames !== undefined
    || character.rating !== null || (character.games ?? 0) >= MIN_LABEL_GAMES);
  if (other) return { name: other.name, source: "character" };
  if (seenNames[0]) return { name: seenNames[0].name, source: "seen_name" };
  if (facts && facts.account.name) return { name: facts.account.name, source: "account" };
  return null;
}

/**
 * The service on the shared SC2Pulse linkage collection. ``identityCache``
 * is injectable so route suites never reach live SC2Pulse.
 *
 * @param {import("../db/connect").DbContext} db
 * @param {{identityCache?: IdentityLookup, logger?: {warn: Function}}} [opts]
 * @returns {OpponentAccountRecordService}
 */
function buildOpponentAccountRecords(db, opts = {}) {
  const identityCache = opts.identityCache
    || new PulseIdentityCache(db.pulseCharacterLinks, { logger: opts.logger });
  return new OpponentAccountRecordService(db, { identityCache });
}

module.exports = {
  OpponentAccountRecordService,
  buildOpponentAccountRecords,
  __internal: { MAX_LABEL_ROWS, MAX_SEEN_NAME_ROWS, MIN_LABEL_GAMES },
};
