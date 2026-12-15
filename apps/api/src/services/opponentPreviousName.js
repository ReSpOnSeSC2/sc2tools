"use strict";

const { MATCHABLE_GAME, distinctGames, replayKeys, removedProfiles } = require("./communityFingerprints");

/** @typedef {Pick<import("../db/connect").DbContext, "games"|"communityReports">} Database */
/** @typedef {Record<string, any>} Row */
const TOON = /^[1-9]\d{0,4}-S2-[1-9]\d{0,4}-[1-9]\d{0,19}$/;
const RACES = ["Terran", "Protoss", "Zerg"].flatMap(r =>
  [r, r.toLowerCase(), r.toUpperCase(), r[0], r[0].toLowerCase()]);
const MAX_ROWS = 1024;
const PROJECTION = {
  _id: 0, date: 1, gameId: 1, playSignatureSha256: 1, "replayFile.sha256": 1,
  myToonHandle: 1, "opponent.pulseId": 1, "opponent.toonHandle": 1,
};

/** A displayed replay name only. Never use a dossier alias, uploader login,
 * Pulse link, clan tag, placeholder or barcode as a previous name.
 * @param {unknown} value */
function readable(value) {
  if (typeof value !== "string" || value.length > 80 || /[\p{C}\uFFFD]/u.test(value)) return null;
  const name = value.trim().replace(/^\[[^\]]{1,24}\]\s*/, "");
  const key = name.normalize("NFKC").replace(/\s+/gu, "");
  if (!/\p{L}/u.test(key) || /^[Il1i|ⅠΙＩｌｉ１｜]+$/u.test(key)
    || /^(?:anonymous|anonymi[sz]ed|anon|player|opponent|unknown|computer|barcode|redacted|hidden|private)[#_-]?\d*$/i.test(key)
    || /^\d+-S2-\d+-\d+$/i.test(key) || /[<>\[\]]/.test(key)) return null;
  return name;
}

/** Search both positions by the exact raw character handle, across races.
 * Hints are deliberate. Missing indexes or incomplete history must produce
 * no assertion instead of a collection scan or a partially checked alias.
 * @param {Database} db @param {string} toon @param {boolean} self */
async function names(db, toon, self) {
  const nameField = self ? "myDisplayName" : "opponent.displayName";
  const match = self
    ? { myToonHandle: toon, myRace: { $in: RACES }, "myPlaySignature.version": { $exists: true } }
    : { "opponent.pulseId": toon };
  const rows = await db.games.find({
    ...MATCHABLE_GAME, ...match, userId: { $type: "string", $ne: "" },
    [nameField]: { $type: "string", $ne: "", $not: /^[Il1i|ⅠΙＩｌｉ１｜]+$/ },
  }, {
    projection: { ...PROJECTION, [nameField]: 1 }, limit: MAX_ROWS + 1, maxTimeMS: 1500,
    hint: self ? "games_fingerprint_player" : { "opponent.pulseId": 1, userId: 1, date: -1 },
  }).toArray();
  if (rows.length > MAX_ROWS) return null;
  /** @type {(Row & {name:string})[]} */
  const found = [];
  for (const row of rows) {
    if (!validObservation(row, toon, self)) continue;
    const name = readable(self ? row.myDisplayName : row.opponent.displayName);
    if (name) found.push({ ...row, name });
  }
  return found;
}

/** @param {Row} row @param {string} toon @param {boolean} self */
function validObservation(row, toon, self) {
  const other = row.opponent?.pulseId;
  if ((self ? row.myToonHandle : other) !== toon || row.myToonHandle === other
    || (row.opponent?.toonHandle != null && row.opponent.toonHandle !== other)
    || (row.playSignatureSha256 && row.replayFile?.sha256 && row.playSignatureSha256 !== row.replayFile.sha256)) return false;
  return typeof row.gameId === "string" && !!row.gameId.trim() && row.date instanceof Date
    && Number.isFinite(row.date.getTime());
}

/** Use only complete, visible observations from this exact character.
 * @param {Database} db @param {string} toonHandle
 * @returns {Promise<Array<Row & {name:string}>|null>} */
async function characterNames(db, toonHandle) {
  if (typeof toonHandle !== "string" || !TOON.test(toonHandle) || !db?.games || !db.communityReports) return null;
  try {
    const [opponent, self] = await Promise.all([names(db, toonHandle, false), names(db, toonHandle, true)]);
    if (!opponent || !self) return null;
    const rows = [...opponent, ...self].sort((a, b) => Number(b.date) - Number(a.date));
    if (!rows.length) return null;
    if ((await removedProfiles(db, [toonHandle])).has(toonHandle)) return null;
    return rows;
  } catch {
    return null;
  }
}

/** @param {string} name */
const normalizedName = name => name.normalize("NFKC").toLowerCase();

/** A direct observation on this character, never a claim about the person
 * behind it. Reject conflicting names even on two copies of the same game.
 * @param {Database} db @param {string} toonHandle
 * @returns {Promise<{name:string,source:"previous_name",games:number}|null>} */
async function previousName(db, toonHandle) {
  const rows = await characterNames(db, toonHandle);
  if (!rows || new Set(rows.map(row => normalizedName(row.name))).size !== 1) return null;
  return { name: rows[0].name, source: "previous_name", games: distinctGames(rows).length };
}

/** Named dossiers may have more than one recorded name. Keep them apart
 * from predictions about other characters and count each replay once.
 * @param {Database} db @param {string} toonHandle @param {string} current */
async function otherNames(db, toonHandle, current) {
  const rows = await characterNames(db, toonHandle) || [];
  // Either replay perspective can supply a name. Discard disputed copies
  // instead of resolving a disagreement by upload order.
  /** @type {Map<string, string|null>} */
  const observations = new Map();
  for (const row of rows) {
    const name = normalizedName(row.name);
    for (const id of replayKeys(row)) {
      observations.set(id, observations.has(id) && observations.get(id) !== name ? null : name);
    }
  }
  const key = normalizedName(readable(current) || "");
  /** @type {Map<string,{name:string,games:number}>} */
  const history = new Map();
  for (const row of distinctGames(rows.filter(r => replayKeys(r).every(id => observations.get(id))))) {
    const label = normalizedName(row.name);
    if (label === key) continue;
    const group = history.get(label) || { name: row.name, games: 0 };
    group.games++;
    history.set(label, group);
  }
  return [...history.values()].sort((a, b) => b.games - a.games);
}

module.exports = { previousName, otherNames, readable };
