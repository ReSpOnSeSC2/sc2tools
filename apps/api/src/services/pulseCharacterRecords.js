"use strict";

/**
 * Reads SC2Pulse ``group/character/full`` rows.
 *
 * One row describes one ladder character and the Battle.net account that
 * owns it. It carries what identifies a barcode exactly: the character's
 * own current name, the account's BattleTag, and (through ``accountId``)
 * every other character on that account. ``PulseIdentityCache`` keeps the
 * result; ``pulseResolver`` uses the same request to turn a Battle.net
 * handle into a character id.
 *
 * The same endpoint answers three questions, by query parameter:
 *   ``characterId=1,2``     characters by SC2Pulse id (at most 500)
 *   ``toonHandle=2-S2-1-5`` characters by exact Battle.net handle (at most 500)
 *   ``accountId=7,8``       every character on those accounts (at most 500
 *                           accounts and 500 characters per response)
 * How it answers (verified live 2026-12-31):
 *   200  the characters it knows; unknown values are simply left out.
 *        An entry that cannot be read leaves open whom it was about, so
 *        then a value that is missing is not one SC2Pulse does not know
 *   404  problem detail "Flattened character group is empty": it knows
 *        none of the values asked for
 *   400  the answer would hold too many characters, or one value cannot be
 *        read (a handle outside its four ladder regions rejects the batch)
 *   anything else, or a body that is not a JSON list (an empty one
 *        included): the request failed
 *   no status at all: it could not be reached, or its answer broke off
 * Each row also carries ``currentStats`` (this season's rating, or null).
 *
 * Only the name part of a BattleTag is ever kept. The ``#1234`` number is
 * what makes a BattleTag addressable, and nothing here needs it.
 *
 * Two flags on a row are honoured without knowing more than their names:
 * ``account.hidden`` and ``members.restrictions``. When either is set the
 * account is read as ``hidden`` and has no account name. The account id is
 * still given, for the callers who have to withhold the whole account.
 */

const { isBarcodeName, shownPlayerName } = require("../util/barcodeName");

const PULSE_API_ROOT = "https://sc2pulse.nephest.com/sc2/api";
const REQUEST_TIMEOUT_MS = 8000;
// The 404 that means "none of these exist", as opposed to a path that moved.
const EMPTY_GROUP_RE = /group is empty/i;
const MAX_RETRY_AFTER_MS = 15 * 60 * 1000;
/**
 * SC2Pulse's four region names to the region number of a Battle.net toon
 * handle. Any other name builds no handle, so a handle read from a row is
 * always one ``TOON_RE`` accepts.
 */
const REGION_CODES = Object.freeze(/** @type {Record<string,string>} */ ({
  US: "1", EU: "2", KR: "3", CN: "5",
}));
// A toon handle SC2Pulse can be asked about: its four ladder regions (US,
// EU, KR, CN) and numbers its own parser accepts. PTR (98) has no ladder.
const TOON_RE = /^[1235]-S2-[1-9]\d{0,4}-[1-9]\d{0,17}$/;
const TAG_KINDS = Object.freeze(["readable", "barcode", "placeholder", "hidden", "none"]);
const RACES = Object.freeze(/** @type {Record<string,string>} */ ({
  TERRAN: "Terran", PROTOSS: "Protoss", ZERG: "Zerg", RANDOM: "Random",
}));
const MAX_NAME_LENGTH = 80;

/**
 * @typedef {"readable"|"barcode"|"placeholder"|"hidden"|"none"} AccountTagKind
 * @typedef {{
 *   pulseCharacterId: string,
 *   accountId: string|null,
 *   proNickname: string|null,
 *   toonHandle: string|null,
 *   name: string|null,
 *   accountName: string|null,
 *   accountTag: AccountTagKind,
 *   games: number|null,
 *   ratingMax: number|null,
 *   ratingNow: number|null,
 *   leagueMax: number|null,
 *   race: string|null,
 * }} CharacterRecord ``ratingNow`` is this season's rating: null when the character is not ranked now
 * @typedef {{records: CharacterRecord[], isWhole: boolean}
 *   | {records: null, status: number|null, retryAfterMs?: number}} GroupAnswer
 *   ``records: null`` is a failed request; ``status`` its HTTP status when there was one. ``isWhole: false``
 *   says that an entry could not be read or does not say what was asked for
 */

/** @param {unknown} value @returns {string|null} */
function idString(value) {
  return value !== undefined && value !== null && value !== "" ? String(value) : null;
}

/**
 * The name before the ``#1234`` discriminator, or ``null``. A BattleTag
 * always carries one (``required``); a character name usually does.
 *
 * SC2Pulse writes a one-letter stand-in (``f#123456``) for a character or
 * account whose name Blizzard never supplied. Real names are longer, so a
 * single character is read as "no name" rather than as a name.
 *
 * Example: ``nameBeforeDiscriminator("Zephyr#1234")`` → ``"Zephyr"``;
 * ``nameBeforeDiscriminator("f#123456")`` → ``null``.
 * @param {unknown} value @param {boolean} [required] @returns {string|null}
 */
function nameBeforeDiscriminator(value, required = true) {
  if (typeof value !== "string" || value.length > MAX_NAME_LENGTH) return null;
  const hash = value.lastIndexOf("#");
  const numbered = hash >= 0 && /^\d+$/.test(value.slice(hash + 1));
  if (!numbered && required) return null;
  const name = (numbered ? value.slice(0, hash) : value).trim();
  return [...name].length > 1 ? name : null;
}

/**
 * What an account's BattleTag can tell a person: a ``readable`` name, a
 * ``barcode`` (many accounts are themselves named with one), a
 * ``placeholder`` (a stand-in or a word such as "Player"), ``hidden``
 * (SC2Pulse marks the account hidden), or ``none`` (missing or malformed).
 *
 * Example: ``classifyBattleTag({ battleTag: "Zephyr#1234" })`` →
 * ``{ accountTag: "readable", accountName: "Zephyr" }``.
 *
 * @param {any} account
 * @returns {{accountTag: AccountTagKind, accountName: string|null}}
 */
function classifyBattleTag(account) {
  if (account && account.hidden === true) return { accountTag: "hidden", accountName: null };
  const tag = account ? account.battleTag : null;
  if (typeof tag !== "string" || !/^[^#]+#\d+$/.test(tag.trim()) || tag.length > MAX_NAME_LENGTH) {
    return { accountTag: "none", accountName: null };
  }
  const name = nameBeforeDiscriminator(tag.trim());
  if (name && isBarcodeName(name)) return { accountTag: "barcode", accountName: null };
  const readable = shownPlayerName(name);
  return readable ? { accountTag: "readable", accountName: readable } : { accountTag: "placeholder", accountName: null };
}

/** @param {unknown} value @param {number} max @returns {number|null} */
function count(value, max) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max ? value : null;
}

/** A pro nickname as it may be shown, like ``teamProNickname`` in pulseMmr.js. @param {unknown} value @returns {string|null} */
function nickname(value) {
  const name = typeof value === "string" ? value.trim() : "";
  return name && name.length <= MAX_NAME_LENGTH ? name : null;
}

/** The race with the most games on this character, or ``null``. @param {any} raceGames */
function mainRace(raceGames) {
  let best = null, most = 0;
  if (!raceGames || typeof raceGames !== "object") return null;
  for (const [key, label] of Object.entries(RACES)) {
    const games = count(raceGames[key], 1e7) || 0;
    if (games > most) { best = label; most = games; }
  }
  return best;
}

/**
 * One response row as a cache record, or ``null`` when it names no character.
 * @param {any} entry
 * @returns {CharacterRecord|null}
 */
function parseCharacterEntry(entry) {
  const members = entry && entry.members;
  const ch = members && members.character;
  const pulseCharacterId = ch ? idString(ch.id) : null;
  if (!pulseCharacterId) return null;
  const region = REGION_CODES[String(ch.region).toUpperCase()];
  const toonHandle = region && /^\d+$/.test(String(ch.realm)) && /^\d+$/.test(String(ch.battlenetId))
    ? `${region}-S2-${ch.realm}-${ch.battlenetId}` : null;
  const { account } = members;
  return {
    pulseCharacterId,
    accountId: account ? idString(account.id) : null,
    proNickname: nickname(members.proNickname),
    toonHandle,
    name: nameBeforeDiscriminator(ch.name, false),
    ...classifyBattleTag(members.restrictions === true ? { hidden: true } : account),
    games: count(entry.totalGamesPlayed, 1e7),
    ratingMax: count(entry.ratingMax, 20000) || null,
    ratingNow: count(entry.currentStats && entry.currentStats.rating, 20000) || null,
    leagueMax: count(entry.leagueMax, 6),
    race: mainRace(members.raceGames),
  };
}

/**
 * How long SC2Pulse asked callers to stay away, from ``Retry-After``.
 * @param {any} res @returns {number|undefined}
 */
function retryAfterMs(res) {
  const raw = res && res.headers && typeof res.headers.get === "function" ? res.headers.get("retry-after") : null;
  const value = typeof raw === "string" ? raw.trim() : "";
  // A number of seconds, or the date until which to wait.
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return ms > 0 ? Math.min(MAX_RETRY_AFTER_MS, ms) : undefined;
}

/** @param {string} text a 404 body @returns {boolean} whether it says "none of these exist" */
function saysEmptyGroup(text) {
  try {
    return EMPTY_GROUP_RE.test(String(JSON.parse(text).detail));
  } catch {
    return false;
  }
}

/**
 * One ``group/character/full`` round trip, read by the status table at
 * the top of this file. An empty list is an answer: SC2Pulse knows none
 * of the values. ``records: null`` means the request failed and may be
 * retried; with ``status: 400`` the batch has to be made smaller.
 *
 * Example: ``fetchCharacterGroup(client, "toonHandle", ["2-S2-1-5550001"])``
 * → ``{ records: [{ pulseCharacterId: "640001", … }], isWhole: true }``.
 *
 * @param {{fetchImpl?: typeof fetch, baseUrl: string, userAgent: string, logger: {warn: Function}, timeoutMs?: number}} client
 * @param {"characterId"|"toonHandle"|"accountId"} parameter
 * @param {string[]} values
 * @returns {Promise<GroupAnswer>}
 */
async function fetchCharacterGroup(client, parameter, values) {
  if (!client.fetchImpl) return { records: null, status: null };
  const url = `${client.baseUrl}/group/character/full?${parameter}=${values.join(",")}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), client.timeoutMs || REQUEST_TIMEOUT_MS);
  if (typeof timer.unref === "function") timer.unref();
  let status = null;
  let retryAfter;
  try {
    const res = await client.fetchImpl(url, {
      headers: { accept: "application/json", "user-agent": client.userAgent },
      signal: controller.signal,
    });
    retryAfter = retryAfterMs(res);
    const text = await res.text();
    status = res.status;
    if (status === 404 && saysEmptyGroup(text)) return { records: [], isWhole: true };
    if (!res.ok) throw new Error(`pulse_http_${res.status}`);
    const payload = JSON.parse(text);
    // Anything but a list is a body that cannot be read, never "none known".
    if (!Array.isArray(payload)) throw new Error("pulse_unreadable_body");
    const records = payload.flatMap((entry) => parseCharacterEntry(entry) || []);
    // The value a record answers for, without which it cannot be told from one that is missing.
    const named = parameter === "characterId" ? "pulseCharacterId" : parameter;
    return { records, isWhole: records.length === payload.length && records.every((record) => record[named]) };
  } catch (err) {
    client.logger.warn({ err: String(err), parameter, count: values.length }, "pulse_links_fetch_failed");
    return { records: null, status, ...(retryAfter ? { retryAfterMs: retryAfter } : {}) };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  PULSE_API_ROOT, TOON_RE, TAG_KINDS,
  parseCharacterEntry, classifyBattleTag, nameBeforeDiscriminator, fetchCharacterGroup,
};
