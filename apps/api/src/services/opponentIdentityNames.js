"use strict";

const { nameHistory, nameHistories, normalizedName, readable } = require("./opponentPreviousName");
const { playerIdentity } = require("./playerIdentityDirectory");

/** @typedef {Record<string,any>} Row */
/** @typedef {Pick<import("../db/connect").DbContext, "games"|"communityReports">} Database */
/** @typedef {import("./playerIdentities").PlayerIdentitiesService} Identities */
/** @typedef {Pick<Identities, "resolveMany"> & Partial<Pick<Identities, "expandedKeys"|"db">>} Directory */
/** @typedef {Map<string, "account"|"player">} Sources */
/** @typedef {Awaited<ReturnType<typeof nameHistory>>["names"][number]} Observation */

/** Older cached links have just a Pulse character ID. Only accept an
 * unambiguous local mapping, then recheck both caches with expandedKeys.
 * @param {import("../db/connect").DbContext} db @param {Row[]} rows */
async function fillMissingHandles(db, rows) {
  const ids = rows.filter(row => !row.toonHandle).map(row => row.pulseCharacterId).filter(Boolean);
  if (!ids.length) return;
  const accounts = await db.pulseAccounts.find({ pulseCharacterId: { $in: ids } }, {
    projection: { _id: 0, pulseCharacterId: 1, toonHandle: 1 }, maxTimeMS: 1500,
  }).toArray();
  const handles = new Map();
  for (const row of accounts) {
    const cid = row.pulseCharacterId;
    handles.set(cid, handles.has(cid) ? null : row.toonHandle);
  }
  for (const row of rows) row.toonHandle ||= handles.get(row.pulseCharacterId);
}

/** Use only local, unambiguous character links. A shared spelling or a close
 * gameplay score must never pull another character into this history.
 * @param {Row} doc @param {Directory} directory */
async function relatedCharacters(doc, directory) {
  /** @type {Sources} */
  const sources = new Map();
  if (!directory.expandedKeys || !directory.db) return sources;
  const db = directory.db;
  /** @type {{expanded?:string[][]}} */
  const lookup = {};
  const [approved] = await directory.resolveMany([doc], lookup);
  const anchor = approved?.target && playerIdentity(approved.target);
  // A reviewed target requires a joint conflict check with the source.
  // Without one, the exact same source was just expanded during resolution.
  const [own, reviewed] = anchor ? await directory.expandedKeys([doc, anchor])
    : lookup.expanded ?? await directory.expandedKeys([doc]);
  if (!own.includes("toon:" + doc.pulseId)) return sources;
  const account = own.find(key => key.startsWith("acct:"));
  const keys = new Set([...own, ...(reviewed || [])]);
  if (approved?.groupKey && reviewed?.length) {
    // Include the other approved sources for the same player. Re-resolve each
    // source against current links so retired or conflicting edges cannot leak in.
    const edges = await db.playerIdentities.find({ active: true, targetKeys: { $in: reviewed } }, {
      projection: { _id: 0, "source.toonHandle": 1, "source.pulseId": 1, "source.pulseCharacterId": 1 },
      maxTimeMS: 1500,
    }).toArray();
    const siblings = edges.map(edge => playerIdentity(edge.source || {}))
      .filter(sibling => sibling?.toonHandle && sibling.toonHandle !== doc.pulseId);
    if (siblings.length) {
      const active = await directory.resolveMany(siblings);
      for (const [i, sibling] of siblings.entries()) {
        if (sibling && active[i]?.groupKey === approved.groupKey) keys.add("toon:" + sibling.toonHandle);
      }
    }
  }
  for (const key of keys) {
    if (key.startsWith("toon:") && key !== "toon:" + doc.pulseId) sources.set(key.slice(5), "player");
  }
  const filters = [];
  for (const key of keys) {
    if (/^acct:[1-9]\d*$/.test(key)) filters.push({ accountId: key.slice(5) });
    if (/^pro:[1-9]\d*$/.test(key)) filters.push({ proId: key.slice(4) });
  }
  if (!filters.length) return sources;
  const rows = await db.pulseCharacterLinks.find({ $or: filters, toonHandle: { $ne: doc.pulseId } }, {
    projection: { _id: 0, pulseCharacterId: 1, toonHandle: 1 }, maxTimeMS: 1500,
  }).toArray();
  if (!rows.length) return sources;
  await fillMissingHandles(db, rows);
  // expandedKeys rejects conflicting toon/character mappings across both caches.
  const associations = await directory.expandedKeys(rows);
  for (const [i, related] of associations.entries()) {
    const toon = rows[i].toonHandle;
    if (!toon || toon === doc.pulseId || !related.includes("toon:" + toon)) continue;
    if (account && related.includes(account)) sources.set(toon, "account");
    else if (related.some(key => (key.startsWith("acct:") || key.startsWith("pro:")) && keys.has(key))) {
      sources.set(toon, "player");
    }
  }
  return sources;
}

/** @param {Sources} sources @param {Map<string,Observation[]>} histories @param {Set<string>} seen */
function associatedNames(sources, histories, seen) {
  /** @type {Map<string,Observation & {source:"account"|"player"}>} */
  const labels = new Map();
  for (const [id, source] of sources) {
    for (const row of histories.get(id) || []) {
      const key = normalizedName(row.name);
      if (seen.has(key)) continue;
      const prior = labels.get(key);
      // Keep the most direct source for a repeated name. Never attribute
      // another account's dates or games to the same Battle.net account.
      if (!prior || (prior.source === "player" && source === "account")) labels.set(key, { ...row, source });
      else if (prior.source === source) {
        prior.games += row.games;
        if (row.firstSeen < prior.firstSeen) prior.firstSeen = row.firstSeen;
        if (row.lastSeen > prior.lastSeen) {
          prior.lastSeen = row.lastSeen;
          prior.name = row.name;
        }
      }
    }
  }
  return [...labels.values()].sort(byLastSeen);
}

/** @param {Observation} a @param {Observation} b */
function byLastSeen(a, b) {
  return b.lastSeen.localeCompare(a.lastSeen) || a.name.localeCompare(b.name);
}

/** @param {Database} db @param {Row} doc @param {Directory|null} directory
 * @returns {Promise<{otherNames:Observation[], associatedNames?:ReturnType<typeof associatedNames>, nameHistoryIncomplete?:boolean}>} */
async function targetNameHistory(db, doc, directory) {
  const { names, incomplete, removed } = await nameHistory(db, doc.pulseId, doc.displayNameSample);
  const exact = { otherNames: names, ...(incomplete ? { nameHistoryIncomplete: true } : {}) };
  if (removed || incomplete || !directory) return exact;
  try {
    const sources = await relatedCharacters(doc, directory);
    if (!sources.size) return exact;
    const { histories, incomplete: partial } = await nameHistories(db, [...sources.keys()]);
    const seen = new Set(names.map(row => normalizedName(row.name)));
    seen.add(normalizedName(readable(doc.displayNameSample) || ""));
    return { ...exact, associatedNames: associatedNames(sources, histories, seen),
      ...(partial ? { nameHistoryIncomplete: true } : {}) };
  } catch {
    return { ...exact, nameHistoryIncomplete: true };
  }
}

/** Decorate only the final visible ranks. The scorer never receives name
 * agreements, candidate histories, or details of links to the target.
 * @param {Database} db @param {Row} target @param {Row[]} top @param {Map<string,string[]>} handles */
async function annotateCandidates(db, target, top, handles) {
  const known = new Map();
  for (const row of target.otherNames || []) known.set(normalizedName(row.name), { name: row.name, source: "character" });
  for (const row of target.associatedNames || []) known.set(normalizedName(row.name), { name: row.name, source: row.source });
  const ids = top.map(candidate => handles.get(candidate.pulseId) || []);
  const { histories, incomplete } = await nameHistories(db, ids.flat());
  if (incomplete) target.nameHistoryIncomplete = true;
  for (const [index, candidate] of top.entries()) {
    const primary = normalizedName(readable(candidate.name) || "");
    const labels = new Map();
    const rows = ids[index].flatMap(id => histories.get(id) || []).sort(byLastSeen);
    for (const row of rows) {
      const key = normalizedName(row.name);
      if (key !== primary && !labels.has(key)) labels.set(key, row.name);
    }
    if (labels.size) candidate.associatedNames = [...labels.values()];
    // A dossier display name by itself cannot vouch for a disputed replay.
    const verified = rows.some(row => normalizedName(row.name) === primary);
    const matches = [...(verified ? [primary] : []), ...labels.keys()].map(key => known.get(key)).filter(Boolean);
    if (matches.length) candidate.nameMatches = matches;
  }
}

module.exports = { targetNameHistory, annotateCandidates };
