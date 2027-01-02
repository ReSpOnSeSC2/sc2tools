"use strict";

/**
 * opponentCharacterCheck — is the SC2Pulse id on a barcode's row its own?
 *
 * The id decides an opponent's rating, its "Revealed as" name, its SC2Pulse
 * link, and which games its public page adds up. It is looked up by the
 * exact Battle.net handle now. Before that it was searched for by name, and
 * for a barcode the search could settle on a team mate with the same
 * spelling. Rows from then can still hold such an id, and a desktop app that
 * has not updated can still send one.
 *
 * So the pass that visits every row about once a day asks SC2Pulse whose
 * handle each barcode has, one request for a whole page of rows. The sweep
 * for rows without an id asks the same way, and so does **Retry SC2Pulse**,
 * in a player's own dossier and in the admin panel. The answer replaces a
 * wrong id. It also settles the name: one that SC2Pulse does not
 * give for exactly this handle goes, whatever put it there.
 *
 * ``pulseIdConfirmedAt`` on a row says when SC2Pulse last said whose the
 * handle is: the id beside it, or nobody's. For ``CONFIRMED_FOR_MS`` from
 * then an upload cannot replace that id. Where SC2Pulse had nobody with the
 * handle, an upload cannot add one for ``NOBODY_FOR_MS``. The pass also
 * looks for a stored game that has another id than the row, or none, and
 * puts the row's on the games.
 *
 * A game loses another player's rating with that player's id, and an old
 * game's rating cannot be had again. So two things make sure that it was
 * another player's. ``confirmedPulseIds`` on the row keeps every id that
 * SC2Pulse gave for the handle. And "nobody" can be a hiccup on SC2Pulse's
 * side: the row gets over that with the next answer, and the games wait
 * until SC2Pulse has said it twice, ``NOBODY_AGAIN_MS`` apart. A row with
 * games that wait is asked about also when its name is readable by then.
 */

const { TOON_RE } = require("./pulseCharacterRecords");
const { isBarcodeName } = require("../util/barcodeName");

const DAY_MS = 24 * 60 * 60 * 1000;
const CONFIRMED_FOR_MS = 30 * DAY_MS;
// Short, because a player can appear on SC2Pulse any day.
const NOBODY_FOR_MS = DAY_MS;
// As long as the sweep waits before it asks about a row again.
const NOBODY_AGAIN_MS = 6 * 60 * 60 * 1000;
// SC2Pulse hardly ever gives a player another id. This only keeps the row small.
const MAX_CONFIRMED_IDS = 10;

/**
 * @typedef {Record<string, any>} Row
 * @typedef {{
 *   confirm?: (toonHandles: string[]) => Promise<Map<string, import("./pulseResolver").CharacterOfHandle>>,
 *   isPaused?: () => boolean,
 * }} Resolver
 * @typedef {{ id: string, isAnswered: boolean, isOpen: boolean, wasWrong: boolean, ownIds?: string[], set: Row }} Check
 *   ``id`` is the one the row has from now on, ``""`` when SC2Pulse has nobody with the handle; ``isAnswered`` says
 *   that SC2Pulse settled it, ``isOpen`` that it was asked and did not; ``ownIds`` comes with an answer that the
 *   stored games get too: every id SC2Pulse has given for the handle so far; ``set`` is what to change on the row
 */

/** @param {Row|null} row @returns {string} */
const idOf = (row) => (typeof row?.pulseCharacterId === "string" ? row.pulseCharacterId : "");

/** @param {Row|null} row @returns {string[]} every id SC2Pulse has given for the row's handle */
const ownIdsOf = (row) => (Array.isArray(row?.confirmedPulseIds) ? row.confirmedPulseIds : []);

/** @param {Row} row @returns {string|undefined} the row's handle, which an old row has in its key alone */
const handleOf = (row) => [row.toonHandle, row.pulseId].find((handle) => TOON_RE.test(handle));

/** @param {Row} row @returns {boolean} whether SC2Pulse had nobody with the handle when it was asked last */
const isWaiting = (row) => !idOf(row) && row.pulseIdConfirmedAt instanceof Date;

/**
 * Whether the row's own id outweighs an uploaded one. The date is about the
 * last id SC2Pulse gave: an older server can have put another beside it.
 * @param {Row|null} row @returns {boolean}
 */
function isConfirmed(row) {
  if (!(row?.pulseIdConfirmedAt instanceof Date)) return false;
  const id = idOf(row), age = Date.now() - row.pulseIdConfirmedAt.getTime();
  return id ? ownIdsOf(row).at(-1) === id && age < CONFIRMED_FOR_MS : age < NOBODY_FOR_MS;
}

/**
 * What came with a row's id and goes with it: the name, and the rating once
 * one was fetched for that id. A replay's own rating that took its place
 * since cannot be told from it, and goes too: the right one is fetched next.
 * @param {Row} row @returns {Row}
 */
const goesWithId = (row) => ({ revealedName: "", ...(row.mmrFetchedAt ? { mmr: null, mmrFetchedAt: null } : {}) });

/**
 * What the id of an uploaded game changes on the opponent's row: nothing
 * when the row has it already, and nothing while the row's own is
 * confirmed. ``isOverruled`` then says that the game was stored with
 * another id, which has to be put right there too.
 *
 * An id that is taken has not been confirmed, so the row is due for the
 * check at once. That goes for a row without an id too: the check may be
 * confirming another one for it at this very moment.
 *
 * Example: ``takeUploadedId("994", {pulseCharacterId: "452", confirmedPulseIds: ["452"],
 * pulseIdConfirmedAt: new Date()})`` → ``{ id: null, isOverruled: true, set: {} }``.
 *
 * @param {unknown} sent
 * @param {Row|null} row the stored row, or null for a new opponent
 * @returns {{ id: string|null, isOverruled: boolean, set: Row }} ``id`` is the new one, or null when the row keeps its own
 */
function takeUploadedId(sent, row) {
  const id = typeof sent === "string" && sent !== idOf(row) ? sent : null;
  if (!id) return { id: null, isOverruled: false, set: {} };
  if (isConfirmed(row)) return { id: null, isOverruled: true, set: {} };
  const isReplacing = row && (idOf(row) || row.pulseIdConfirmedAt);
  return {
    id, isOverruled: false,
    set: { ...(isReplacing ? goesWithId(row) : {}), pulseCharacterId: id, pulseIdConfirmedAt: null, revealedNameCheckedAt: null },
  };
}

/**
 * Ask SC2Pulse whose handles the barcodes among the rows have, and say for
 * every row what to change on it. An id that was another player's goes with
 * the rating that came with it. Nothing changes on a row with a readable
 * name, unless it had none when SC2Pulse had nobody with the handle, or
 * when SC2Pulse's answer cannot be read.
 *
 * @param {Resolver|null} resolver
 * @param {Row[]} rows
 * @param {Date} now
 * @returns {Promise<(Check|null)[]>} one for each row, in their order; null for a barcode that was not asked
 *   about, because SC2Pulse is being left alone after an outage: its turn is still to come
 */
async function checkCharacterIds(resolver, rows, now) {
  const handles = rows.filter((row) => isBarcodeName(row.displayNameSample) || isWaiting(row)).flatMap((row) => handleOf(row) ?? []);
  const answers = resolver?.confirm && handles.length > 0 ? await resolver.confirm(handles) : new Map();
  return rows.map((row) => {
    const handle = handleOf(row) ?? "", answer = answers.get(handle);
    if (answer) return checked(row, answer, now);
    const isOpen = Boolean(resolver?.confirm) && handles.includes(handle);
    if (isOpen && resolver?.isPaused?.()) return null;
    return { id: idOf(row), isAnswered: false, isOpen, wasWrong: false, set: {} };
  });
}

/** @param {Row} row @param {import("./pulseResolver").CharacterOfHandle} answer @param {Date} now @returns {Check} */
function checked(row, answer, now) {
  const id = answer.id || "";
  const old = idOf(row);
  const ownIds = [...ownIdsOf(row).filter((own) => own !== id), ...(id ? [id] : [])].slice(-MAX_CONFIRMED_IDS);
  // The id goes with its date, so that a date never vouches for an id another request wrote. Where there is none, the
  // sweep for rows without an id asks again. It takes only rows that say their handle.
  const set = {
    ...(row.toonHandle ? {} : { toonHandle: handleOf(row) }),
    pulseCharacterId: id, pulseIdConfirmedAt: now, revealedName: answer.revealedName,
    ...(id ? { confirmedPulseIds: ownIds } : { pulseResolveAttemptedAt: now }),
  };
  return {
    id, isAnswered: true, isOpen: false, wasWrong: id !== old, ...(id || isNobodyAgain(row, now) ? { ownIds } : {}),
    // A row without an id has its rating from its own handle.
    set: old && id !== old ? { ...goesWithId(row), ...set } : set,
  };
}

/**
 * The update that puts an id on a row that was read a while ago. Other
 * requests can have changed the row since, so what it has at that very
 * moment decides about its rating: one that was fetched for another id goes,
 * and one that was fetched for this id stays. A row without an id has its
 * rating from its own handle.
 *
 * Example: ``keepOwnRating({ pulseCharacterId: "452" })`` takes the fetched rating of
 * a row that has the id "994", and leaves that of a row that has "452" by now.
 *
 * @param {Row} set what changes; the id is empty when SC2Pulse has nobody with the handle
 * @returns {Row[]} an update pipeline
 */
function keepOwnRating(set) {
  const isOthers = { $and: ["$mmrFetchedAt", { $not: [{ $in: [{ $ifNull: ["$pulseCharacterId", ""] }, ["", set.pulseCharacterId]] }] }] };
  const answer = Object.entries(set).map(([field, value]) => [field, { $literal: value }]);
  const rating = ["mmr", "mmrFetchedAt"].map((field) => [field, { $cond: [isOthers, null, `$${field}`] }]);
  return [{ $set: Object.fromEntries([...answer, ...rating]) }];
}

/** @param {Row} row @param {Date} now @returns {boolean} whether SC2Pulse had nobody with the handle a while ago too */
function isNobodyAgain(row, now) {
  return isWaiting(row) && now.getTime() - row.pulseIdConfirmedAt.getTime() >= NOBODY_AGAIN_MS;
}

module.exports = { takeUploadedId, checkCharacterIds, keepOwnRating, handleOf, ownIdsOf, CONFIRMED_FOR_MS, NOBODY_FOR_MS, NOBODY_AGAIN_MS };
