"use strict";

/** @typedef {import("./playerIdentities").PlayerIdentitiesService} Directory */
/** @typedef {{pulseId:string,toonHandle:string,pulseCharacterId:string|null}} Character */
/** @typedef {{accountId?:string|null,proId?:string|null}} Link */
const TOON = /^[1-9]\d{0,4}-S2-[1-9]\d{0,4}-[1-9]\d{0,19}$/;
const ID = /^[1-9]\d{0,19}$/;

/** @param {unknown} value */
function approvedKey(value) {
  if (typeof value !== "string") return false;
  if (value.startsWith("identity:toon:")) return TOON.test(value.slice("identity:toon:".length));
  return /^(?:identity:pulse|pro|acct):[1-9]\d{0,19}$/.test(value)
    || /^identity:[A-Za-z0-9_-]{1,80}$/.test(value);
}

/** Check the exact route against both caches before using an account or pro.
 * @param {Character} row @param {string[]|undefined} keys
 * @param {Map<string,Link>} links @param {(toon:string,cid:string)=>void} claim */
function directKeys(row, keys, links, claim) {
  const toon = row.pulseId;
  const cids = new Set(row.pulseCharacterId ? [row.pulseCharacterId] : []);
  /** @type {Set<string>} */
  const accounts = new Set();
  /** @type {Set<string>} */
  const pros = new Set();
  for (const key of keys || []) {
    if (key === "toon:" + toon) continue;
    if (typeof key !== "string" || !/^(?:pulse|acct|pro):[1-9]\d{0,19}$/.test(key)) return null;
    if (key.startsWith("pulse:")) {
      claim(toon, key.slice(6));
      cids.add(key.slice(6));
    } else (key.startsWith("pro:") ? pros : accounts).add(key);
  }
  if (cids.size > 1) return null;
  const link = cids.size ? links.get([...cids][0]) : undefined;
  for (const [prefix, value] of /** @type {const} */ ([["pro:", link?.proId], ["acct:", link?.accountId]])) {
    if (value == null) continue;
    // Older Pulse link providers may use opaque, nonnumeric IDs.
    if (typeof value !== "string") return null;
    if (!ID.test(value) && (keys || !/^[A-Za-z][\w-]{0,63}$/.test(value))) return null;
    (prefix === "pro:" ? pros : accounts).add(prefix + value);
  }
  if (accounts.size > 1 || pros.size > 1) return null;
  return { account: [...accounts][0], pro: [...pros][0] };
}

/** @param {Record<string,any>[]} docs @param {Map<string,string>} result */
function finalistRows(docs, result) {
  /** @type {Map<string,Character>} */
  const byToon = new Map();
  /** @type {Map<string,string>} */
  const byCid = new Map();
  /** @param {string} toon */
  function isolate(toon) { result.set(toon, "pulse:" + toon); }
  /** @param {string} toon @param {string} cid */
  function claim(toon, cid) {
    const previous = byCid.get(cid);
    if (previous && previous !== toon) {
      isolate(previous);
      isolate(toon);
    } else byCid.set(cid, toon);
  }
  /** @param {Character} row @param {unknown} raw */
  function observe(row, raw) {
    if (raw == null || raw === "") return;
    const cid = Number.isSafeInteger(raw) ? String(raw) : raw;
    if (typeof cid !== "string" || !ID.test(cid)) return isolate(row.pulseId);
    claim(row.pulseId, cid);
    if (row.pulseCharacterId && row.pulseCharacterId !== cid) isolate(row.pulseId);
    row.pulseCharacterId = cid;
  }

  for (const doc of docs) {
    const toon = doc?.pulseId;
    if (typeof toon !== "string" || !TOON.test(toon)) continue;
    const row = byToon.get(toon) || { pulseId: toon, toonHandle: toon, pulseCharacterId: null };
    byToon.set(toon, row);
    if (doc.toonHandle && doc.toonHandle !== toon) isolate(toon);
    observe(row, doc.pulseCharacterId);
    // A community profile's most frequent CID can mask disagreement within
    // its recent sample. Ignore the other participant and uploader metadata.
    if (Array.isArray(doc.games)) for (const game of doc.games) {
      if (game?.opponent?.pulseId === toon) observe(row, game.opponent.pulseCharacterId);
    }
  }
  const rows = [...byToon.values()].filter(row => !result.has(row.pulseId));
  return { rows, claim, isolate };
}

/** Resolve only finalists. A pulse:<toon> entry explicitly forbids falling
 * back to an ambiguous CID. Missing entries retain the old exact-ID fallback.
 * @param {(Pick<Directory,"resolveMany"> & Partial<Pick<Directory,"expandedKeys">>)|null|undefined} directory
 * @param {Record<string,any>[]} docs
 * @param {Map<string,Link>} links
 * @returns {Promise<Map<string,string>>} */
async function candidateLinkKeys(directory, docs, links) {
  /** @type {Map<string,string>} */
  const result = new Map();
  const { rows, claim, isolate } = finalistRows(docs, result);
  if (!rows.length) return result;
  // Use the same exact-key lookup for conflict checks and active reviews.
  // A failed approval read must not discard conflicts already observed.
  /** @type {{expanded?:string[][]}} */
  const lookup = {};
  const approved = await Promise.resolve().then(() => directory?.resolveMany(rows, lookup)).catch(() => null);
  // Older directory adapters may resolve approvals without exposing keys.
  const expanded = lookup.expanded ?? await Promise.resolve().then(() => directory?.expandedKeys?.(rows)).catch(() => null);
  /** @type {Map<string,Set<string>>} */
  const accountPros = new Map();
  const candidates = [];
  for (const [index, row] of rows.entries()) {
    const toon = row.pulseId;
    const keys = expanded?.[index];
    // expandedKeys returns [] when the route, directory and Pulse cache disagree.
    if (expanded && (!Array.isArray(keys) || !keys.includes("toon:" + toon))) {
      isolate(toon);
      continue;
    }
    const direct = directKeys(row, keys, links, claim);
    const reviewed = approved?.[index]?.groupKey;
    if (!direct || (reviewed != null && !approvedKey(reviewed))) isolate(toon);
    else candidates.push({ toon, ...direct, reviewed });
  }
  // Only a directly observed account/pro pair can lift an account-only
  // sibling. An approval applies to its own row, never as a bridge.
  for (const { toon, account, pro, reviewed } of candidates) {
    if (result.has(toon) || !account || !pro || (reviewed && reviewed !== pro)) continue;
    const ids = accountPros.get(account) || new Set();
    ids.add(pro);
    accountPros.set(account, ids);
  }
  for (const { toon, account, pro, reviewed } of candidates) {
    if (result.has(toon)) continue;
    const ids = accountPros.get(account);
    const player = pro || (ids && [...ids][0]);
    if ((ids && ids.size > 1) || (player && reviewed?.startsWith("pro:") && reviewed !== player)) {
      isolate(toon);
      continue;
    }
    const group = reviewed || player || account;
    if (group) result.set(toon, group);
  }
  return result;
}

module.exports = { candidateLinkKeys };
