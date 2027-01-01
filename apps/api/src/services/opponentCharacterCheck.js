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
 */

const { TOON_RE } = require("./pulseCharacterRecords");
const { isBarcodeName } = require("../util/barcodeName");

const DAY_MS = 24 * 60 * 60 * 1000;
const CONFIRMED_FOR_MS = 30 * DAY_MS;
// Short, because a player can appear on SC2Pulse any day.
const NOBODY_FOR_MS = DAY_MS;

/**
 * @typedef {Record<string, any>} Row
 * @typedef {{
 *   confirm?: (toonHandles: string[]) => Promise<Map<string, import("./pulseResolver").CharacterOfHandle>>,
 *   isPaused?: () => boolean,
 * }} Resolver
 * @typedef {{ id: string, isAnswered: boolean, wasWrong: boolean, set: Row }} Check ``id`` is the one the row has
 *   from now on, ``""`` when SC2Pulse has nobody with the handle; ``isAnswered`` says that SC2Pulse settled it;
 *   ``set`` is what to change on the row
 */

/** @param {Row|null} row @returns {string} */
const idOf = (row) => (typeof row?.pulseCharacterId === "string" ? row.pulseCharacterId : "");

/** @param {Row|null} row @returns {boolean} whether the row's own id outweighs an uploaded one */
function isConfirmed(row) {
  if (!(row?.pulseIdConfirmedAt instanceof Date)) return false;
  return Date.now() - row.pulseIdConfirmedAt.getTime() < (idOf(row) ? CONFIRMED_FOR_MS : NOBODY_FOR_MS);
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
 * Example: ``takeUploadedId("994", {pulseCharacterId: "452", pulseIdConfirmedAt: new Date()})``
 * → ``{ id: null, isOverruled: true, set: {} }``.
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
 * name, or when SC2Pulse's answer cannot be read.
 *
 * @param {Resolver|null} resolver
 * @param {Row[]} rows
 * @param {Date} now
 * @returns {Promise<(Check|null)[]>} one for each row, in their order; null for a barcode that was not asked
 *   about, because SC2Pulse is being left alone after an outage: its turn is still to come
 */
async function checkCharacterIds(resolver, rows, now) {
  const handles = rows.filter((row) => TOON_RE.test(row.toonHandle) && isBarcodeName(row.displayNameSample))
    .map((row) => row.toonHandle);
  const answers = resolver?.confirm && handles.length > 0 ? await resolver.confirm(handles) : new Map();
  return rows.map((row) => {
    const answer = answers.get(row.toonHandle);
    if (answer) return checked(row, answer, now);
    if (resolver?.isPaused?.() && handles.includes(row.toonHandle)) return null;
    return { id: idOf(row), isAnswered: false, wasWrong: false, set: {} };
  });
}

/** @param {Row} row @param {import("./pulseResolver").CharacterOfHandle} answer @param {Date} now @returns {Check} */
function checked(row, answer, now) {
  const id = answer.id || "";
  const old = idOf(row);
  // The id goes with its date, so that a date never vouches for an id another request wrote.
  const set = { pulseCharacterId: id, pulseIdConfirmedAt: now, revealedName: answer.revealedName };
  // A row without an id has its rating from its own handle.
  return { id, isAnswered: true, wasWrong: id !== old, set: old && id !== old ? { ...goesWithId(row), ...set } : set };
}

module.exports = { takeUploadedId, checkCharacterIds, CONFIRMED_FOR_MS, NOBODY_FOR_MS };
