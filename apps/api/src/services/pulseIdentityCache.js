"use strict";

/**
 * PulseIdentityCache — what SC2Pulse records about the account behind a
 * ladder character, looked up by the character's exact Battle.net handle.
 *
 * A barcode hides a name, not an account. SC2Pulse answers
 * ``group/character/full?toonHandle=…`` with the one character that has
 * that handle and its account's BattleTag, of which only the name part is
 * kept, and through ``?accountId=…`` with every other character on the same
 * Battle.net account.
 * No name is ever searched for, so two players who share a barcode
 * spelling cannot be mixed up.
 *
 * Answers are kept by ``PulseIdentityStore``. Names are personal, so they
 * are not kept for long: an answer is asked for again after a week and is
 * never served after a month. A character SC2Pulse no longer returns loses
 * its stored answer at once: if that was a hiccup upstream, one request a
 * day later brings it back, and if it was a removal no name lingers here.
 *
 * An account counts as withheld when SC2Pulse marks it hidden or flags any
 * of its characters. No name or detail is kept then, as each of its
 * characters would lead to the same person. What is kept is that it is
 * withheld and whose the character is, which the removal check needs. It
 * stays withheld until a new list of its characters has none that is flagged.
 *
 * SC2Pulse is a free, single-maintainer community service. Every request
 * goes through the paced, bounded door in ``pulseGroupRequests.js``, and
 * handles it does not know, or cannot read, are left alone for a day. A
 * failure degrades to "fewer answers" with ``partial: true``; nothing
 * throws into a request handler.
 */

const { TOON_RE } = require("./pulseCharacterRecords");
const { PulseGroupRequests, MAX_BATCH } = require("./pulseGroupRequests");
const { PulseIdentityStore, MAX_ROSTER, WITHHELD } = require("./pulseIdentityStore");
const { RecentMap } = require("../util/recentMap");

const DAY_MS = 24 * 60 * 60 * 1000;
// Handles one call reads from the cache. How many it may ask SC2Pulse for
// is bounded separately, by the request budget.
const MAX_HANDLES_PER_CALL = 5000;
const REFRESH_MS = 7 * DAY_MS;
const MISS_TTL_MS = DAY_MS;
// Handles kept for one account's removal check. Real accounts have far fewer.
const MAX_KIN = 100;

/**
 * @typedef {import("./pulseCharacterRecords").CharacterRecord} CharacterRecord
 * @typedef {import("./pulseGroupRequests").Budget} Budget
 * @typedef {import("./pulseIdentityStore").RosterEntry} RosterEntry
 * @typedef {import("./pulseIdentityStore").IdentityRecord} IdentityRecord
 */

class PulseIdentityCache {
  /**
   * @param {import('mongodb').Collection} collection the shared ``pulse_character_links`` collection
   * @param {ConstructorParameters<typeof PulseGroupRequests>[0] & {requests?: Pick<PulseGroupRequests, "budget"|"split">}} [opts]
   *   ``requests`` replaces the door to SC2Pulse; the other options build the default one
   */
  constructor(collection, opts = {}) {
    if (!collection) throw new Error("PulseIdentityCache: collection required");
    this.now = opts.now || (() => Date.now());
    this.store = new PulseIdentityStore(collection, { now: this.now, logger: opts.logger });
    this.requests = opts.requests || new PulseGroupRequests(opts);
    /**
     * What SC2Pulse recently had nothing for, by handle or ``acct:<id>``:
     * it does not know it (``unknown``) or rejects it (``unreadable``).
     * @type {RecentMap<"unknown"|"unreadable">}
     */
    this.misses = new RecentMap({ ttlMs: MISS_TTL_MS, now: this.now });
  }

  /**
   * The account record for each Battle.net toon handle
   * (``<region>-S2-<realm>-<id>``) SC2Pulse knows. With ``roster`` each
   * record also lists the other characters on its account.
   *
   * Every handle is served from the cache when it is there; what is
   * missing is asked for in the order given, as far as the request budget
   * reaches. ``partial: true`` means some handles or accounts were left
   * for a later call: the budget or the time ran out, or SC2Pulse was
   * unreachable. With ``roster`` the first handles are answered in full
   * before the next are begun, as a record means little without its list.
   *
   * Never throws.
   *
   * @param {unknown} toonHandles
   * @param {{roster?: boolean}} [opts]
   * @returns {Promise<{ records: Map<string, IdentityRecord>, partial: boolean }>}
   */
  async lookup(toonHandles, opts = {}) {
    /** @type {Map<string, IdentityRecord>} */
    const records = new Map();
    const all = sanitizeHandles(toonHandles);
    const handles = all.slice(0, MAX_HANDLES_PER_CALL);
    let partial = all.length > handles.length;
    if (handles.length === 0) return { records, partial };
    const cached = await this.store.read(handles);
    const need = handles.filter((handle) => {
      const hit = cached.get(handle);
      const miss = this.misses.get(handle);
      // A handle SC2Pulse cannot read keeps its older answer: nothing was said against it.
      if (hit && (miss === "unreadable" || this.now() - hit.checkedAt.getTime() < REFRESH_MS)) records.set(handle, hit);
      return !miss && !records.has(handle);
    });
    const budget = this.requests.budget();
    const listAccounts = async (/** @type {IdentityRecord[]} */ some) => {
      if (opts.roster && await this._fillRosters(some, budget)) partial = true;
    };
    // What an earlier call left unlisted comes first.
    await listAccounts([...records.values()]);
    for (let i = 0; i < need.length; i += MAX_BATCH.toonHandle) {
      const group = need.slice(i, i + MAX_BATCH.toonHandle);
      const answered = await this._fetchCharacters(group, cached, budget);
      for (const handle of group) {
        if (!answered.has(handle)) partial = true;
        // Stale-while-error: an older answer is still this exact character.
        const record = answered.has(handle) ? answered.get(handle) : cached.get(handle);
        if (record) records.set(handle, record);
      }
      await listAccounts(group.flatMap((handle) => records.get(handle) || []));
    }
    return { records, partial };
  }

  /**
   * Ask SC2Pulse for the handles and keep what it says. A handle maps to
   * its record, or to ``null`` when SC2Pulse answered and has no such
   * character; a handle that could not be asked for is absent. One that
   * SC2Pulse rejects maps to its older answer, which stays stored.
   *
   * @private
   * @param {string[]} need
   * @param {Map<string, IdentityRecord>} cached older answers, whose rosters carry over
   * @param {Budget} budget
   * @returns {Promise<Map<string, IdentityRecord|null>>}
   */
  async _fetchCharacters(need, cached, budget) {
    /** @type {Map<string, IdentityRecord|null>} */
    const answered = new Map();
    await this.requests.split("toonHandle", need, budget, async (batch, characters) => {
      if (!characters) {
        for (const handle of batch) {
          this.misses.set(handle, "unreadable");
          answered.set(handle, cached.get(handle) || null);
        }
        return;
      }
      const checkedAt = new Date(this.now());
      for (const handle of batch) answered.set(handle, null);
      for (const character of characters) {
        const handle = character.toonHandle;
        // Only a character whose own region, realm and id were asked for.
        if (!handle || answered.get(handle) !== null) continue;
        const prior = cached.get(handle);
        answered.set(handle, {
          pulseCharacterId: character.pulseCharacterId, toonHandle: handle, accountId: character.accountId,
          kin: prior ? prior.kin : [], checkedAt, ...answerFor(character, prior),
          withheldAt: character.accountTag === WITHHELD.accountTag ? checkedAt : prior?.withheldAt || null,
        });
      }
      const found = /** @type {IdentityRecord[]} */ (batch.map((handle) => answered.get(handle)).filter(Boolean));
      const gone = batch.filter((handle) => !answered.get(handle));
      for (const handle of gone) this.misses.set(handle, "unknown");
      await this.store.save(found.map((record) => untilListed(record, cached.get(record.toonHandle))), gone);
    });
    return answered;
  }

  /**
   * List the other characters on each record's account, in place. An
   * account that is withheld already is not listed. One where a listed
   * character turns out to be flagged becomes withheld here.
   * An account SC2Pulse cannot list (it rejects the id, or answers with
   * nothing although the character was just there) keeps ``roster: null``
   * and is left alone for a day: "not known" must never read as "none".
   *
   * @private
   * @param {IdentityRecord[]} records
   * @param {Budget} budget
   * @returns {Promise<boolean>} whether some account was left for a later call
   */
  async _fillRosters(records, budget) {
    const wanting = records.filter((record) => record.accountId && record.accountTag !== "hidden"
      && !this.misses.has(`acct:${record.accountId}`)
      && !(record.roster && record.rosterAt && this.now() - record.rosterAt.getTime() < REFRESH_MS));
    /** @type {Map<string, CharacterRecord[]>} */
    const listed = new Map();
    const ids = [...new Set(wanting.map((record) => /** @type {string} */ (record.accountId)))];
    await this.requests.split("accountId", ids, budget, (batch, characters) => {
      const asked = new Set(batch);
      for (const character of characters || []) {
        // Only a character on an account that was asked for.
        if (!character.accountId || !asked.has(character.accountId)) continue;
        listed.set(character.accountId, [...(listed.get(character.accountId) || []), character]);
      }
      for (const id of batch) if (!listed.has(id)) this.misses.set(`acct:${id}`, characters ? "unknown" : "unreadable");
    });
    const rosterAt = new Date(this.now());
    const filled = wanting.filter((record) => listed.has(/** @type {string} */ (record.accountId)));
    for (const record of filled) {
      const characters = listed.get(/** @type {string} */ (record.accountId)) || [];
      const handles = characters.flatMap((character) => character.toonHandle || []);
      record.kin = [...new Set([...handles, ...record.kin])].slice(0, MAX_KIN);
      const flagged = characters.some((character) => character.accountTag === "hidden");
      Object.assign(record, flagged ? { ...WITHHELD, withheldAt: rosterAt }
        : { roster: rosterOf(record, characters), rosterAt, withheldAt: null });
    }
    await this.store.saveListed(filled);
    return ids.some((id) => !listed.has(id) && !this.misses.has(`acct:${id}`));
  }
}

/**
 * Battle.net toon handles on a region SC2Pulse tracks, deduped, order
 * preserved. One unreadable value would fail a whole batch upstream.
 *
 * @param {unknown} raw
 * @returns {string[]}
 */
function sanitizeHandles(raw) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((value) => typeof value === "string" && TOON_RE.test(value)))];
}

/**
 * What is kept of a character. For one SC2Pulse withholds that is only that
 * it does. The list of its account's characters carries over from the older
 * answer until it is renewed, unless the account is another one now.
 *
 * @param {CharacterRecord} character
 * @param {IdentityRecord|undefined} prior the older answer
 */
function answerFor(character, prior) {
  if (character.accountTag === "hidden") return WITHHELD;
  const { accountTag, name, accountName, proNickname, games, ratingMax, ratingNow, leagueMax, race } = character;
  const same = prior?.pulseCharacterId === character.pulseCharacterId && prior.accountId === character.accountId;
  return {
    accountTag, name, accountName, proNickname, games, ratingMax, ratingNow, leagueMax, race,
    roster: same ? prior.roster : null, rosterAt: same ? prior.rosterAt : null,
  };
}

/**
 * The form in which a new answer is stored before its account is listed. An
 * account that was withheld may have been so for another character, which
 * this answer says nothing about: then only that it is withheld is stored,
 * and ``saveListed`` puts the answer in once the list is clear.
 *
 * @param {IdentityRecord} record
 * @param {IdentityRecord|undefined} prior the older answer
 * @returns {IdentityRecord}
 */
function untilListed(record, prior) {
  const isInDoubt = prior?.accountTag === WITHHELD.accountTag && prior.accountId === record.accountId;
  return isInDoubt ? { ...record, ...WITHHELD } : record;
}

/**
 * The other characters on the record's account, most played first. A pro
 * profile belongs to the account, so the record already carries it and no
 * entry repeats it.
 *
 * @param {IdentityRecord} record
 * @param {CharacterRecord[]} characters every character SC2Pulse lists for the account
 * @returns {RosterEntry[]}
 */
function rosterOf(record, characters) {
  return characters
    .filter((other) => other.pulseCharacterId !== record.pulseCharacterId)
    .sort((a, b) => (b.games || 0) - (a.games || 0) || a.pulseCharacterId.localeCompare(b.pulseCharacterId))
    .slice(0, MAX_ROSTER)
    .map((other) => ({
      pulseCharacterId: other.pulseCharacterId, toonHandle: other.toonHandle, name: other.name,
      games: other.games, ratingMax: other.ratingMax,
      ratingNow: other.ratingNow, leagueMax: other.leagueMax, race: other.race,
    }));
}

module.exports = {
  PulseIdentityCache,
  __internal: { MAX_ROSTER, MAX_HANDLES_PER_CALL },
};
