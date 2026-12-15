"use strict";

const { MATCHABLE_GAME, replayKeys, removedProfiles } = require("./communityFingerprints");

/** @typedef {Pick<import("../db/connect").DbContext, "games"|"communityReports">} Database */
/** @typedef {Record<string, any>} Row */
/** @typedef {{name:string, games:number, firstSeen:string, lastSeen:string}} NameRecord */
/** @typedef {{keys:string[], name:string|null, time:number}} Match */
/** @typedef {Map<string, Match>} Matches */
const TOON = /^[1-9]\d{0,4}-S2-[1-9]\d{0,4}-[1-9]\d{0,19}$/;
const BARCODE = /^[Il1i|ⅠΙＩｌｉ１｜]+$/u;
const RACES = ["Terran", "Protoss", "Zerg"].flatMap(r =>
  [r, r.toLowerCase(), r.toUpperCase(), r[0], r[0].toLowerCase()]);
// Bound the number of characters held at once, never the number of replays or names.
const BATCH_SIZE = 16;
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
  if (!/\p{L}/u.test(key) || BARCODE.test(key)
    || /^(?:anonymous|anonymi[sz]ed|anon|player|opponent|unknown|computer|barcode|redacted|hidden|private)[#_-]?\d*$/i.test(key)
    || /^\d+-S2-\d+-\d+$/i.test(key) || /[<>\[\]]/.test(key)) return null;
  return name;
}

/** @param {string} name */
const normalizedName = name => name.normalize("NFKC").trim().toLowerCase();

/** @param {Row} row @param {string} toon @param {boolean} self */
function validObservation(row, toon, self) {
  const other = row.opponent?.pulseId;
  if ((self ? row.myToonHandle : other) !== toon || row.myToonHandle === other
    || (row.opponent?.toonHandle != null && row.opponent.toonHandle !== other)
    || (row.playSignatureSha256 && row.replayFile?.sha256 && row.playSignatureSha256 !== row.replayFile.sha256)) return false;
  return typeof row.gameId === "string" && !!row.gameId.trim() && row.date instanceof Date
    && Number.isFinite(row.date.getTime());
}

/** A copy from the other seat can connect previously separate game IDs
 * through the file hash or the match time and handles. Keep those keys
 * together, including when any copy disputes the name for this match.
 * @param {Matches} matches @param {Row} row @param {string|null} name */
function observe(matches, row, name) {
  const keys = replayKeys(row);
  /** @type {Match} */
  let match = { keys: [], name, time: row.date.getTime() };
  for (const key of keys) {
    let copy = matches.get(key);
    if (!copy || copy === match) continue;
    // Move the smaller set of keys to avoid repeatedly copying a large group.
    if (copy.keys.length > match.keys.length) [match, copy] = [copy, match];
    if (!match.name || !copy.name || normalizedName(match.name) !== normalizedName(copy.name)) match.name = null;
    else if (copy.time > match.time || (copy.time === match.time && copy.name < match.name)) match.name = copy.name;
    match.time = Math.max(match.time, copy.time);
    for (const id of copy.keys) {
      matches.set(id, match);
      match.keys.push(id);
    }
  }
  for (const key of keys) {
    if (matches.has(key)) continue;
    match.keys.push(key);
    matches.set(key, match);
  }
}

/** @param {Matches} matches */
function summarize(matches) {
  /** @type {Map<string, NameRecord>} */
  const names = new Map();
  for (const [id, match] of matches) {
    // Exactly one representative per distinct match, irrespective of upload order.
    if (id !== match.keys[0] || !match.name) continue;
    const key = normalizedName(match.name);
    const date = new Date(match.time).toISOString();
    const record = names.get(key);
    if (!record) {
      names.set(key, { name: match.name, games: 1, firstSeen: date, lastSeen: date });
      continue;
    }
    record.games++;
    if (date < record.firstSeen) record.firstSeen = date;
    if (date > record.lastSeen || (date === record.lastSeen && match.name < record.name)) {
      record.lastSeen = date;
      record.name = match.name;
    }
  }
  return [...names.values()].sort((a, b) => b.lastSeen.localeCompare(a.lastSeen) || a.name.localeCompare(b.name));
}

/** Stream only the fields needed to attribute and deduplicate a name.
 * The opponent index also covers legacy rows with no play signature.
 * @param {Database} db @param {Map<string, Matches>} batch @param {boolean} self
 * @param {boolean} [legacyIndex] */
async function scan(db, batch, self, legacyIndex = false) {
  const ids = { $in: [...batch.keys()] };
  const nameField = self ? "myDisplayName" : "opponent.displayName";
  const match = self ? { myToonHandle: ids } : { "opponent.pulseId": ids };
  const partialIndex = legacyIndex ? { myRace: { $in: RACES }, "myPlaySignature.version": { $exists: true } } : {};
  const rows = db.games.find({
    ...MATCHABLE_GAME, ...match, ...partialIndex, userId: { $type: "string", $ne: "" },
    [nameField]: { $type: "string", $ne: "" },
  }, {
    projection: { ...PROJECTION, [nameField]: 1 }, batchSize: 128, maxTimeMS: 5000,
    hint: self ? (legacyIndex ? "games_fingerprint_player" : "games_name_history_player")
      : { "opponent.pulseId": 1, userId: 1, date: -1 },
  });
  for await (const row of rows) {
    const toon = self ? row.myToonHandle : row.opponent?.pulseId;
    const matches = batch.get(toon);
    if (!matches || !validObservation(row, toon, self)) continue;
    const raw = self ? row.myDisplayName : row.opponent.displayName;
    const name = readable(raw);
    // A barcode is evidence against a readable label on another copy of
    // this same game. An unknown or missing display name says nothing.
    if (name || (typeof raw === "string" && raw.length <= 80
      && BARCODE.test(raw.trim().replace(/^\[[^\]]{1,24}\]\s*/, "").normalize("NFKC").replace(/\s+/gu, "")))) {
      observe(matches, row, name);
    }
  }
}

/** During index rollout the previous player index still covers analyzed
 * games. Report that limitation even if this narrower query succeeds.
 * @param {Database} db @param {Map<string, Matches>} batch */
async function scanPlayer(db, batch) {
  try {
    await scan(db, batch, true);
    return false;
  } catch (error) {
    const code = /** @type {Row} */ (error)?.code;
    if (code !== 27 && !(code === 2 && error instanceof Error && /hint/i.test(error.message))) throw error;
    await scan(db, batch, true, true);
    return true;
  }
}

/** Each batch needs complete reads of both seats and a current moderation
 * check. A failed batch cannot expose unverified or partially checked rows.
 * The caller can exclude each character's current display name separately.
 * @param {Database} db @param {string[]} toonHandles */
async function collectHistories(db, toonHandles) {
  /** @type {Map<string, NameRecord[]>} */
  const histories = new Map();
  const removed = /** @type {Set<string>} */ (new Set());
  const ids = [...new Set(toonHandles.filter(id => typeof id === "string" && TOON.test(id)))];
  let incomplete = false;
  for (let start = 0; start < ids.length; start += BATCH_SIZE) {
    const toons = ids.slice(start, start + BATCH_SIZE);
    /** @type {Map<string, Matches>} */
    const batch = new Map(toons.map(id => [id, new Map()]));
    try {
      const [opponent, player] = await Promise.allSettled([scan(db, batch, false), scanPlayer(db, batch)]);
      // Even an interrupted name read must not make a removed target
      // eligible for history on linked characters.
      const hidden = await removedProfiles(db, toons);
      for (const toon of toons) if (hidden.has(toon)) removed.add(toon);
      if (opponent.status === "rejected" || player.status === "rejected") {
        incomplete = true;
        continue;
      }
      if (player.value) incomplete = true;
      for (const [toon, matches] of batch) {
        if (!hidden.has(toon)) histories.set(toon, summarize(matches));
      }
    } catch {
      incomplete = true;
    }
  }
  return { histories, incomplete, removed };
}

/** @param {Database} db @param {string[]} toonHandles */
async function nameHistories(db, toonHandles) {
  const { histories, incomplete } = await collectHistories(db, toonHandles);
  return { histories, incomplete };
}

/** Keep the exact target's history independent of linked or ranked profiles.
 * @param {Database} db @param {string} toonHandle @param {string} [current]
 * @returns {Promise<{names:NameRecord[], incomplete:boolean, removed?:true}>} */
async function nameHistory(db, toonHandle, current) {
  const { histories, incomplete, removed } = await collectHistories(db, [toonHandle]);
  if (removed.has(toonHandle)) return { names: [], incomplete, removed: true };
  const key = normalizedName(readable(current) || "");
  const names = (histories.get(toonHandle) || []).filter(row => normalizedName(row.name) !== key);
  return { names, incomplete };
}

module.exports = { nameHistory, nameHistories, normalizedName, readable };
