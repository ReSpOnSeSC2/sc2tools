"use strict";

/**
 * PulseCharacterLinkService — the global, cross-user cache of
 * SC2Pulse "same player" linkage.
 *
 * SC2Pulse unifies characters two ways:
 *   * ``account.id`` — characters on the same Battle.net account
 *     (name changes, multi-region alts of one login).
 *   * ``proId`` — community-verified pro/player identity that links
 *     characters ACROSS accounts (the revealed-barcode case), with
 *     ``proNickname`` as the name the community knows them by.
 *
 * The Opponents tab groups a user's opponent rows into one row per
 * real player using those two keys. This service owns the character →
 * ``{accountId, proId, proNickname}`` mapping, batch-fetched from
 * ``GET /group/character/full?characterId=…`` (accepts up to 500 ids
 * per request — verified live 2026-07-21; 501 ids → HTTP 400) and
 * persisted in a shared collection so the linkage for any opponent is
 * pulled from SC2Pulse once, ever, across all platform users.
 *
 * SC2Pulse is a free, single-maintainer community service, so the
 * client is deliberately gentle: linkage barely changes, so positive
 * rows live for a week; ids SC2Pulse doesn't know (deleted or never
 * ranked) are negative-cached for a day; and each ``getLinks`` call
 * spends at most ``MAX_BATCHES_PER_CALL`` upstream requests — a huge
 * opponent list warms up over a handful of visits instead of firing
 * dozens of requests at once, and the response says ``partial: true``
 * so the caller knows more will resolve later. After two requests in a
 * row that failed, or one that SC2Pulse refused as too many, nothing is
 * asked for a minute. A batch it rejects (400) does not count.
 *
 * Every failure path degrades to "fewer links known" — never throws
 * into a request handler.
 */

const { COLLECTIONS } = require("../config/constants");
const { stampVersion } = require("../db/schemaVersioning");

const PULSE_API_ROOT = "https://sc2pulse.nephest.com/sc2/api";
const REQUEST_TIMEOUT_MS = 8000;
// Hard upstream cap on ids per group/character/full request.
const BATCH_SIZE = 500;
// Upstream requests one getLinks call may spend. Everything beyond
// (BATCH_SIZE * MAX_BATCHES_PER_CALL) uncached ids waits for a later
// call and is reported via ``partial``.
const MAX_BATCHES_PER_CALL = 4;
// Account/pro linkage is effectively append-only; a week keeps a
// newly-revealed barcode reasonably fresh without re-crawling.
const LINK_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// Ids SC2Pulse returned nothing for — retried daily so a player who
// gets ranked (or revealed) later still shows up.
const MISS_TTL_MS = 24 * 60 * 60 * 1000;
// How long SC2Pulse is left alone once its requests fail.
const OUTAGE_PAUSE_MS = 60 * 1000;
// How long a row remembers the account of a character SC2Pulse no longer
// returns, or returns on another account.
const PAST_ACCOUNT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const NOOP_LOGGER = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
};

/**
 * @typedef {{
 *   accountId: string | null,
 *   proId: string | null,
 *   proNickname: string | null,
 *   toonHandle?: string | null,
 *   withheldAt?: Date | null,
 * }} CharacterLink ``withheldAt`` is when SC2Pulse said that it withholds the account or the character, or null
 *   when it does not. It stays in the row, for accountStanding.js
 */

class PulseCharacterLinkService {
  /**
   * @param {import('mongodb').Collection} collection
   *        The shared ``pulse_character_links`` collection.
   * @param {{
   *   fetchImpl?: typeof fetch,
   *   now?: () => number,
   *   logger?: { warn: Function, info: Function, debug: Function },
   *   linkTtlMs?: number,
   *   missTtlMs?: number,
   *   maxBatchesPerCall?: number,
   *   userAgent?: string,
   *   baseUrl?: string,
   * }} [opts]
   */
  constructor(collection, opts = {}) {
    if (!collection) {
      throw new Error("PulseCharacterLinkService: collection required");
    }
    this.col = collection;
    this.fetchImpl = opts.fetchImpl || globalThis.fetch;
    this.now = opts.now || (() => Date.now());
    this.logger = opts.logger || NOOP_LOGGER;
    this.linkTtlMs =
      typeof opts.linkTtlMs === "number" && opts.linkTtlMs > 0
        ? opts.linkTtlMs
        : LINK_TTL_MS;
    this.missTtlMs =
      typeof opts.missTtlMs === "number" && opts.missTtlMs > 0
        ? opts.missTtlMs
        : MISS_TTL_MS;
    this.maxBatchesPerCall =
      typeof opts.maxBatchesPerCall === "number" && opts.maxBatchesPerCall > 0
        ? opts.maxBatchesPerCall
        : MAX_BATCHES_PER_CALL;
    this.userAgent =
      opts.userAgent ||
      "sc2tools.com opponent-grouping (+https://sc2tools.com)";
    this.baseUrl = (opts.baseUrl || PULSE_API_ROOT).replace(/\/+$/, "");
    this.pausedUntil = 0;
    /** How many requests failed since the last answer. */
    this.failures = 0;
  }

  /**
   * Character → linkage for a set of SC2Pulse character ids. Serves
   * the persistent cache first, then spends a bounded number of
   * upstream batch requests on ids that are uncached or stale.
   *
   * ``links`` only contains characters SC2Pulse actually knows
   * (``accountId`` is always present on a hit). ``partial: true``
   * means some requested ids were left unresolved this call — either
   * the per-call upstream budget ran out or SC2Pulse was unreachable —
   * and a later call will fill them in.
   *
   * Never throws.
   *
 * @param {Array<string|number>} characterIds
   * @param {{includeIdentity?:boolean,isUrgent?:boolean}} [opts] with ``includeIdentity`` a row from before handles
   *   were stored, or from before it said whether SC2Pulse withholds the account, is asked for again. With
   *   ``isUrgent`` SC2Pulse is asked also while it is being left alone
   * @returns {Promise<{ links: Map<string, CharacterLink>, partial: boolean }>}
   */
  async getLinks(characterIds, opts = {}) {
    /** @type {Map<string, CharacterLink>} */
    const links = new Map();
    const ids = sanitizeIds(characterIds);
    if (ids.length === 0) return { links, partial: false };

    const stored = await this._readCache(ids);
    const cachedById = stored || new Map();
    /** @type {string[]} */
    const needFetch = [];
    for (const id of ids) {
      const doc = cachedById.get(id);
      const isComplete = !opts.includeIdentity || !doc?.accountId || (doc.toonHandle && doc.withheldAt !== undefined);
      if (doc && this._isFresh(doc) && isComplete) {
        appendLink(links, doc);
      } else {
        needFetch.push(id);
      }
    }
    if (needFetch.length === 0) return { links, partial: false };

    const budget = this.maxBatchesPerCall * BATCH_SIZE;
    const toFetch = needFetch.slice(0, budget);
    let partial = needFetch.length > budget;

    for (let i = 0; i < toFetch.length; i += BATCH_SIZE) {
      const batch = toFetch.slice(i, i + BATCH_SIZE);
      const { found, isWhole } = await this._fetchBatch(batch, opts.isUrgent);
      const answered = batch.filter((id) => isWhole || found.has(id));
      if (answered.length < batch.length) {
        // Upstream unreachable, or an answer with entries that could not
        // be read — stale-while-error: serve whatever stale rows we do
        // hold for the others and flag partial so the client knows to
        // come back.
        partial = true;
        const known = new Set(answered);
        for (const id of batch) {
          const doc = known.has(id) ? null : cachedById.get(id);
          if (doc) appendLink(links, doc);
        }
      }
      for (const doc of await this._persistBatch(answered, found, stored)) {
        appendLink(links, doc);
      }
    }
    return { links, partial };
  }

  /**
   * Cached rows for a set of ids, keyed by character id, or ``null``
   * when they cannot be read. The live fetch still runs then.
   *
   * @private
   * @param {string[]} ids
   * @returns {Promise<Map<string, any>|null>}
   */
  async _readCache(ids) {
    /** @type {Map<string, any>} */
    const cachedById = new Map();
    try {
      const cursor = this.col.find(
        { pulseCharacterId: { $in: ids } },
        {
          projection: {
            _id: 0,
            pulseCharacterId: 1,
            accountId: 1,
            proId: 1,
            proNickname: 1,
            toonHandle: 1,
            fetchedAt: 1,
            withheldAt: 1,
            pastAccountId: 1,
            pastToonHandle: 1,
            goneAt: 1,
          },
        },
      );
      for await (const doc of cursor) {
        if (typeof doc.pulseCharacterId === "string") {
          cachedById.set(doc.pulseCharacterId, doc);
        }
      }
    } catch (err) {
      this.logger.warn({ err }, "pulse_links_cache_read_failed");
      return null;
    }
    return cachedById;
  }

  /**
   * Write-through one fetched batch: every answered id gets a row —
   * ids absent from the SC2Pulse response become negative rows (null
   * linkage) so the miss TTL applies to them. Which account a character
   * was on before moves to ``pastAccountId`` (pastOf). Returns the docs
   * (hit AND miss) for the caller's links map. A write failure is logged
   * and swallowed; the data is still served this call and refetched next
   * time. So is an answer for rows that could not be read: writing it
   * would erase what they remember.
   *
   * @private
   * @param {string[]} batch
   * @param {Map<string, CharacterLink>} fetched
   * @param {Map<string, any>|null} stored the rows as they were, or null when they could not be read
   * @returns {Promise<Array<CharacterLink & {pulseCharacterId: string, fetchedAt: Date}>>}
   */
  async _persistBatch(batch, fetched, stored) {
    const writeAt = new Date(this.now());
    /** @type {Array<CharacterLink & {pulseCharacterId: string, fetchedAt: Date}>} */
    const docs = [];
    /** @type {import('mongodb').AnyBulkWriteOperation[]} */
    const writes = [];
    for (const id of batch) {
      const entry = fetched.get(id) || null;
      const before = stored?.get(id);
      const doc = {
        pulseCharacterId: id,
        accountId: entry ? entry.accountId : null,
        proId: entry ? entry.proId : null,
        proNickname: entry ? entry.proNickname : null,
        toonHandle: entry?.toonHandle || null,
        fetchedAt: writeAt,
      };
      const past = pastOf(before, doc.accountId, writeAt);
      docs.push(doc);
      writes.push({
        updateOne: {
          filter: { pulseCharacterId: id },
          update: {
            $setOnInsert: stampVersion(
              { pulseCharacterId: id },
              COLLECTIONS.PULSE_CHARACTER_LINKS,
            ),
            $set: {
              accountId: doc.accountId,
              proId: doc.proId,
              proNickname: doc.proNickname,
              toonHandle: doc.toonHandle,
              withheldAt: (entry || before)?.withheldAt || null,
              fetchedAt: writeAt,
              updatedAt: writeAt,
              ...past,
            },
            ...(!past && FORGET_PAST),
          },
          upsert: true,
        },
      });
    }
    if (stored && writes.length > 0) {
      try {
        await this.col.bulkWrite(writes, { ordered: false });
      } catch (err) {
        this.logger.warn(
          { err, count: writes.length },
          "pulse_links_cache_write_failed",
        );
      }
    }
    return docs;
  }

  /**
   * @private
   * @param {{ accountId?: unknown, fetchedAt?: unknown }} doc
   * @returns {boolean}
   */
  _isFresh(doc) {
    const fetchedAt =
      doc.fetchedAt instanceof Date ? doc.fetchedAt.getTime() : null;
    if (fetchedAt === null) return false;
    const ttl = doc.accountId ? this.linkTtlMs : this.missTtlMs;
    return this.now() - fetchedAt < ttl;
  }

  /**
   * One ``group/character/full`` round-trip. ``found`` holds the
   * characters SC2Pulse knows from this batch. Ids absent from it are
   * negative — deleted or never ranked — only when the answer could be
   * read in full (``isWhole``): not after a failed request or in the
   * pause that follows one, and not when an entry names no character.
   *
   * @private
   * @param {string[]} batch
   * @param {boolean} [isUrgent]
   * @returns {Promise<{ found: Map<string, CharacterLink>, isWhole: boolean }>}
   */
  async _fetchBatch(batch, isUrgent = false) {
    /** @type {Map<string, CharacterLink>} */
    const found = new Map();
    if (!this.fetchImpl || (this.now() < this.pausedUntil && !isUrgent)) return { found, isWhole: false };
    const url =
      `${this.baseUrl}/group/character/full` +
      `?characterId=${batch.join(",")}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    if (typeof timer.unref === "function") timer.unref();
    let payload, status = null;
    try {
      const res = await this.fetchImpl(url, {
        headers: {
          accept: "application/json",
          "user-agent": this.userAgent,
        },
        signal: controller.signal,
      });
      status = res.status;
      const text = await res.text();
      // SC2Pulse answers an all-unknown batch with a 404 that says so
      // ("…group is empty"): an answer, so the ids are remembered as
      // unknown instead of being asked for again on every call.
      const noneKnown = status === 404 && /group is empty/i.test(text);
      if (!res.ok && !noneKnown) throw new Error(`pulse_http_${status}`);
      payload = noneKnown ? [] : JSON.parse(text);
      if (!Array.isArray(payload)) throw new Error("pulse_answer_not_a_list");
      this.failures = 0;
    } catch (err) {
      // A batch SC2Pulse rejects (400) says nothing about the next one, and one can also be too slow or break
      // something by itself. It must not hold up everybody's, so it takes two in a row.
      if (status !== 400) this.failures += 1;
      if (status === 429 || (status !== 400 && this.failures > 1)) this.pausedUntil = this.now() + OUTAGE_PAUSE_MS;
      this.logger.warn(
        { err: String(err), count: batch.length },
        "pulse_links_fetch_failed",
      );
      return { found, isWhole: false };
    } finally {
      clearTimeout(timer);
    }
    const at = new Date(this.now());
    let isWhole = true;
    for (const entry of payload) {
      const members = entry && entry.members;
      const ch = members && members.character;
      if (ch && ch.id !== undefined && ch.id !== null) found.set(String(ch.id), linkOf(members, at));
      else isWhole = false;
    }
    return { found, isWhole };
  }
}

/** Takes away what a row remembers of an account its character was on. */
const FORGET_PAST = Object.freeze({ $unset: { pastAccountId: "", pastToonHandle: "", goneAt: "" } });

/**
 * What a row remembers of the account its character was on, once SC2Pulse
 * returns the character on another account, or not at all. Nobody follows
 * it to the account or from the handle: it is there so that a removal on
 * that account still reaches the character (accountStanding.js). Only the
 * last account before the present one is remembered.
 *
 * @param {any} before the row as it was, if there was one
 * @param {string|null} accountId the account the character is on now
 * @param {Date} at
 * @returns {{pastAccountId: string, pastToonHandle: string|null, goneAt: Date}|null}
 */
function pastOf(before, accountId, at) {
  if (before?.accountId && before.accountId !== accountId) {
    return { pastAccountId: before.accountId, pastToonHandle: before.toonHandle || null, goneAt: at };
  }
  if (!before?.pastAccountId || before.pastAccountId === accountId) return null;
  return { pastAccountId: before.pastAccountId, pastToonHandle: before.pastToonHandle || null, goneAt: before.goneAt || at };
}

/**
 * Forget the accounts that characters left a month ago. Never throws.
 *
 * @param {import('mongodb').Collection} collection the shared ``pulse_character_links`` collection
 * @param {{now?: () => number, logger?: {warn: Function}}} [opts]
 * @returns {Promise<void>}
 */
async function forgetPastAccounts(collection, { now = Date.now, logger = NOOP_LOGGER } = {}) {
  const cutoff = new Date(now() - PAST_ACCOUNT_TTL_MS);
  try {
    // ``$exists`` lets the sparse index on that field find the few rows.
    await collection.updateMany({ pastAccountId: { $exists: true }, goneAt: { $lt: cutoff } }, [
      // On a character that is on an account now, this mark is about that one.
      { $set: { withheldAt: { $cond: [{ $ifNull: ["$accountId", false] }, "$withheldAt", null] } } },
      { $unset: ["pastAccountId", "pastToonHandle", "goneAt"] },
    ], { maxTimeMS: 3000 });
  } catch (err) {
    logger.warn({ err: String(err) }, "pulse_links_forget_failed");
  }
}

/**
 * Whose a character is, read from the ``members`` of one SC2Pulse
 * ``group/character/full`` row.
 *
 * Who plays a hidden account or a restricted character is not ours to
 * say, so such a row gives no pro profile, and ``withheldAt`` says why.
 *
 * @param {any} members a row's members, with a ``character``
 * @param {Date} at when SC2Pulse gave the row
 * @returns {CharacterLink & {toonHandle: string|null, withheldAt: Date|null}}
 */
function linkOf(members, at) {
  const { character: ch, account } = members;
  const id = (/** @type {unknown} */ value) => (value !== undefined && value !== null ? String(value) : null);
  const mayName = members.restrictions !== true && account?.hidden !== true;
  const region = /** @type {Record<string,string>} */ ({ US: "1", NA: "1", EU: "2", KR: "3", CN: "5", SEA: "6" })[String(ch.region).toUpperCase()];
  return {
    accountId: id(account?.id),
    proId: mayName ? id(members.proId) : null,
    proNickname: mayName && typeof members.proNickname === "string" && members.proNickname ? members.proNickname : null,
    toonHandle: region && /^\d+$/.test(String(ch.realm)) && /^\d+$/.test(String(ch.battlenetId))
      ? `${region}-S2-${ch.realm}-${ch.battlenetId}` : null,
    withheldAt: mayName ? null : at,
  };
}

/**
 * Numeric-string ids only, deduped, order preserved. Anything else
 * (toon handles, empty strings) is silently dropped — those opponents
 * simply stay ungrouped.
 *
 * @param {unknown} raw
 * @returns {string[]}
 */
function sanitizeIds(raw) {
  if (!Array.isArray(raw)) return [];
  /** @type {string[]} */
  const out = [];
  const seen = new Set();
  for (const v of raw) {
    const id = String(v === undefined || v === null ? "" : v).trim();
    if (!/^\d+$/.test(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * Add a cache/fetch doc to the outgoing links map — hits only.
 * Negative rows (no accountId) carry no grouping signal and are
 * omitted so the payload stays proportional to what's linkable.
 *
 * @param {Map<string, CharacterLink>} links
 * @param {{
 *   pulseCharacterId: string,
 *   accountId?: unknown,
 *   proId?: unknown,
 *   proNickname?: unknown,
 * }} doc
 */
function appendLink(links, doc) {
  const accountId =
    typeof doc.accountId === "string" && doc.accountId ? doc.accountId : null;
  const proId = typeof doc.proId === "string" && doc.proId ? doc.proId : null;
  if (!accountId && !proId) return;
  links.set(doc.pulseCharacterId, {
    accountId,
    proId,
    proNickname:
      typeof doc.proNickname === "string" && doc.proNickname
        ? doc.proNickname
        : null,
  });
}

module.exports = {
  PulseCharacterLinkService, linkOf, pastOf, FORGET_PAST, forgetPastAccounts,
  __internal: { sanitizeIds, BATCH_SIZE, LINK_TTL_MS, MISS_TTL_MS, OUTAGE_PAUSE_MS },
};
