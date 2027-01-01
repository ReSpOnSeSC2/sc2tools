"use strict";

const { accountStanding, fillMissingHandles } = require("./accountStanding");
const { nameHistory, nameHistories, normalizedName, readable } = require("./opponentPreviousName");
const { playerIdentity } = require("./playerIdentityDirectory");

/** @typedef {Record<string,any>} Row */
/** @typedef {Pick<import("../db/connect").DbContext, "games"|"communityReports">} Database */
/** @typedef {import("./playerIdentities").PlayerIdentitiesService} Identities */
/** @typedef {Pick<Identities, "resolveMany"> & Partial<Pick<Identities, "expandedKeys"|"db">>} Directory */
/** @typedef {Map<string, "account"|"player">} Sources */
/** @typedef {Awaited<ReturnType<typeof nameHistory>>["names"][number]} Observation */
/** @typedef {{otherNames:Observation[], associatedNames?:ReturnType<typeof associatedNames>, nameHistoryIncomplete?:boolean}} NameHistory */
/** @typedef {{logger?:{info?:Function}|null, ranks?:Map<string,number>|null}} LinkReport */
/** @typedef {Awaited<ReturnType<typeof accountStanding>>|null} Standing */

// What the matcher must not copy into its response with a target's name
// history stays beside that history, never inside it: the handles of the
// linked characters, and the names that may not be shown.
/** @type {WeakMap<object, {sources?: Sources, carried: string[]}>} */
const besideHistory = new WeakMap();

/** Every other name the target carried in replays, also when a removal keeps
 * them from being shown. It serves one purpose: a character's own earlier
 * name must not be suggested as the name of somebody who plays like it.
 * @param {object|null} history a targetNameHistory result @returns {string[]} */
function carriedNames(history) {
  return (history && besideHistory.get(history)?.carried) || [];
}

/** What was decided about these characters' accounts, or null when that
 * cannot be read: nobody can be vouched for then. Without a directory there
 * are no link records to ask.
 * @param {Directory|null|undefined} directory @param {string[]} handles @returns {Promise<Standing>} */
async function standingOf(directory, handles) {
  if (!directory?.db) return { removed: new Set(), hidden: new Set() };
  return accountStanding(directory.db, handles).catch(() => null);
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

/** The linked characters that may be named or marked. Whoever is on an
 * account with a removed character is left out, and so is an account that
 * SC2Pulse withholds.
 * @param {Row} doc @param {Directory} directory @returns {Promise<Sources>} */
async function shownCharacters(doc, directory) {
  const sources = await relatedCharacters(doc, directory);
  if (!sources.size || !directory.db) return sources;
  const { removed, hidden } = await accountStanding(directory.db, [...sources.keys()]);
  return new Map([...sources].filter(([id]) => !removed.has(id) && !hidden.has(id)));
}

/** Names seen on one exact character, then on characters linked to it.
 * A removal after a report covers the whole Battle.net account: it leaves
 * no name at all here, as in the account record. An account that SC2Pulse
 * withholds keeps the names of its own replays and gets no linked ones.
 * Example: targetNameHistory(db, { pulseId: "1-S2-1-7" }, null) resolves to
 * { otherNames: [] } for a character never seen under another name.
 * @param {Database} db @param {Row} doc @param {Directory|null} directory
 * @returns {Promise<NameHistory>} */
async function targetNameHistory(db, doc, directory) {
  const [own, standing] = await Promise.all([
    nameHistory(db, doc.pulseId, doc.displayNameSample), standingOf(directory, [doc.pulseId]),
  ]);
  const { history, sources } = await shownHistory(db, doc, directory, own, standing);
  besideHistory.set(history, { sources, carried: own.names.map(row => row.name) });
  return history;
}

/** The part of a target's names that may be shown, and the linked characters
 * it came from.
 * @param {Database} db @param {Row} doc @param {Directory|null} directory
 * @param {Awaited<ReturnType<typeof nameHistory>>} own @param {Standing} standing
 * @returns {Promise<{history:NameHistory, sources?:Sources}>} */
async function shownHistory(db, doc, directory, { names, incomplete, removed }, standing) {
  if (!standing) return { history: { otherNames: [], nameHistoryIncomplete: true } };
  if (standing.removed.size) return { history: { otherNames: [] } };
  const exact = { otherNames: names, ...(incomplete ? { nameHistoryIncomplete: true } : {}) };
  if (removed || incomplete || !directory || standing.hidden.size) return { history: exact };
  try {
    const sources = await shownCharacters(doc, directory);
    if (!sources.size) return { history: exact };
    const { histories, incomplete: partial } = await nameHistories(db, [...sources.keys()]);
    const seen = new Set(names.map(row => normalizedName(row.name)));
    seen.add(normalizedName(readable(doc.displayNameSample) || ""));
    return { sources, history: { ...exact, associatedNames: associatedNames(sources, histories, seen),
      ...(partial ? { nameHistoryIncomplete: true } : {}) } };
  } catch {
    return { history: { ...exact, nameHistoryIncomplete: true } };
  }
}

/** How link records tie one ranked profile to the target, if they do. Only
 * the shown character can claim the shared account. Another character of the
 * same profile counts as the wider player record.
 * @param {Sources} sources @param {string} shown @param {string[]} ids
 * @returns {"account"|"player"|undefined} */
function linkOf(sources, shown, ids) {
  if (ids.includes(shown) && sources.has(shown)) return sources.get(shown);
  return ids.some(id => sources.has(id)) ? "player" : undefined;
}

/** A character's place in the first comparison of the whole pool, best first.
 * @param {Map<string,number>} ranks @param {string} id @returns {number|null} */
function poolPlace(ranks, id) {
  const own = ranks.get(id);
  if (own == null) return null;
  let place = 1;
  // The shortlist uses this order: higher similarity first, then the handle.
  for (const [other, rank] of ranks) {
    if (rank > own || (rank === own && other.localeCompare(id) < 0)) place++;
  }
  return place;
}

/** @param {"account"|"player"} kind @param {Sources} sources @param {Row[]} top
 * @param {Map<string,string[]>} handles @param {Map<string,number>} ranks */
function linkCounts(kind, sources, top, handles, ranks) {
  /** @type {number|null} */
  let poolRank = null;
  let links = 0;
  for (const [id, source] of sources) {
    if (source !== kind) continue;
    links++;
    const place = poolPlace(ranks, id);
    if (place !== null && (poolRank === null || place < poolRank)) poolRank = place;
  }
  const scored = [...handles].filter(([shown, ids]) => linkOf(sources, shown, ids) === kind).length;
  /** @type {number|null} */
  const rank = top.find(candidate => candidate.linkedBy === kind)?.rank ?? null;
  return { links, poolRank, scored, rank };
}

/** One line for each comparison whose target has linked characters, to show
 * where they ranked. Counts and places only: never a handle, a name, an
 * account, a game or the caller. A failure here cannot affect the result.
 * @param {Sources} sources @param {Row[]} top @param {Map<string,string[]>} handles
 * @param {LinkReport} [report] */
function reportLinkRanks(sources, top, handles, report) {
  try {
    const logger = report?.logger;
    if (!logger || typeof logger.info !== "function") return;
    const ranks = report?.ranks || new Map();
    const account = linkCounts("account", sources, top, handles, ranks);
    const player = linkCounts("player", sources, top, handles, ranks);
    logger.info({
      pool: ranks.size, scored: handles.size, shown: top.length,
      accountLinks: account.links, accountPoolRank: account.poolRank,
      accountScored: account.scored, accountRank: account.rank,
      playerLinks: player.links, playerPoolRank: player.poolRank,
      playerScored: player.scored, playerRank: player.rank,
    }, "opponent_identity_link_rank");
  } catch { /* Diagnostics must not affect a completed comparison. */ }
}

/** The characters of a suggested profile whose names may stand beside it. An
 * account SC2Pulse withholds does not say which characters belong together,
 * so only the suggested one is left then.
 * @param {string} shown the suggested character @param {string[]} ids the whole profile @param {Standing} standing */
function shownIds(shown, ids, standing) {
  if (!standing || ids.some(id => standing.removed.has(id))) return [];
  return ids.some(id => standing.hidden.has(id)) ? ids.filter(id => id === shown) : ids;
}

/** Decorate only the final visible ranks. The scorer never receives name
 * agreements, candidate histories, or details of links to the target.
 * Example: annotateCandidates(db, target, top, handles, history) can add
 * nameMatches or linkedBy to a row of top. It never moves or rescores a row.
 * A suggested profile on an account with a removed character gets neither.
 * @param {Database} db @param {Row} target @param {Row[]} top @param {Map<string,string[]>} handles
 * @param {object|null} [history] the barcode's own targetNameHistory result, which finds its linked characters
 * @param {LinkReport & {directory?: Directory|null}} [context] */
async function annotateCandidates(db, target, top, handles, history, context) {
  const sources = history ? besideHistory.get(history)?.sources : undefined;
  const known = new Map();
  for (const row of target.otherNames || []) known.set(normalizedName(row.name), { name: row.name, source: "character" });
  for (const row of target.associatedNames || []) known.set(normalizedName(row.name), { name: row.name, source: row.source });
  const ids = top.map(candidate => handles.get(candidate.pulseId) || []);
  const [{ histories, incomplete }, standing] = await Promise.all([
    nameHistories(db, ids.flat()), standingOf(context?.directory, ids.flat()),
  ]);
  if (incomplete || !standing) target.nameHistoryIncomplete = true;
  for (const [index, candidate] of top.entries()) {
    const shown = shownIds(candidate.pulseId, ids[index], standing);
    const primary = normalizedName(readable(candidate.name) || "");
    const labels = new Map();
    const rows = shown.flatMap(id => histories.get(id) || []).sort(byLastSeen);
    for (const row of rows) {
      const key = normalizedName(row.name);
      if (key !== primary && !labels.has(key)) labels.set(key, row.name);
    }
    if (labels.size) candidate.associatedNames = [...labels.values()];
    // A dossier display name by itself cannot vouch for a disputed replay.
    const verified = rows.some(row => normalizedName(row.name) === primary);
    const matches = [...(verified ? [primary] : []), ...labels.keys()].map(key => known.get(key)).filter(Boolean);
    if (matches.length) candidate.nameMatches = matches;
    // A link is shown only through characters whose moderation state was
    // rechecked by the name read above. It is a label, never a score.
    const linkedBy = sources && linkOf(sources, candidate.pulseId, shown.filter(id => histories.has(id)));
    if (linkedBy) candidate.linkedBy = linkedBy;
  }
  if (sources) reportLinkRanks(sources, top, handles, context);
}

module.exports = { targetNameHistory, carriedNames, annotateCandidates };
