"use strict";

// Deliberately independent of db/connect and all online resolvers. They can
// create indexes, write through caches or request fresh data from SC2Pulse.
const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createRequire } = require("node:module");
const { createReadStream } = require("node:fs");
const { createInterface } = require("node:readline");
const { parseArgs, isDeepStrictEqual } = require("node:util");
const api = createRequire(require.resolve("../../apps/api/package.json"));
const { MongoClient } = api("mongodb");
const { DEFAULTS, COLLECTIONS } = api("./src/config/constants");
const { STATS_GAME_MATCH } = api("./src/util/gameVisibility");
const { sanitizePlaySignature } = api("./src/validation/playSignature");
const { isBarcodeLikeName } = api("./src/services/opponentIdentityMatcher");
const { currentFullGroupLayout } = api("./src/services/archivedGroupLayout");

const sha = (text) => createHash("sha256").update(text).digest("hex");
const toon = (value) => typeof value === "string" && /^[1-9]\d{0,4}-S2-[1-9]\d{0,4}-[1-9]\d{0,19}$/.test(value) ? value : null;
const id = (value) => (typeof value === "string" || Number.isSafeInteger(value))
  && /^[1-9]\d{0,19}$/.test(String(value)) ? String(value) : null;
const digest = (value) => typeof value === "string" && /^[a-f0-9]{64}$/i.test(value) ? value.toLowerCase() : null;
const races = new Map(["Terran", "Zerg", "Protoss"].flatMap((race) =>
  [race, race.toUpperCase(), race.toLowerCase(), race[0], race[0].toLowerCase()].map((variant) => [variant, race])));
const cursor = (db, name, query, projection) =>
  db.collection(name).find(query, { projection: { _id: 0, ...projection }, batchSize: 128 });

// Stream the evidence to a private staging file. Memory retains one small
// selection record per match, never every signature or raw personal names.
async function writer(filename) {
  const handle = await fs.open(filename, "wx", 0o600);
  let buffer = "";
  async function flush() {
    if (buffer) await handle.writeFile(buffer);
    buffer = "";
  }
  return {
    async append(text) { buffer += text; if (buffer.length >= 512 * 1024) await flush(); },
    async close() { try { await flush(); } finally { await handle.close(); } },
  };
}

// A replay can have several exports and two different agent game IDs.
// A canonical match uses both exact participants and replay-end time. A
// shared file hash or simultaneous games with conflicting metadata invalidate
// *all* affected copies, so neither side can leak across holdout splits.
function claim(index, key, match) {
  const prior = index.get(key);
  if (prior && prior !== match) prior.conflict = match.conflict = true;
  else index.set(key, match);
}

function nameRole(name) {
  if (typeof name !== "string" || name.length > 80 || /[\x00-\x1f\x7f]/.test(name)) return null;
  const clean = name.trim();
  if (!clean || /^(?:unknown|unnamed player|anonymous|computer)$/i.test(clean) || toon(clean)) return null;
  return isBarcodeLikeName(clean);
}

function captureRole(side, role) {
  if (role === null) return;
  if (side.barcode !== null && side.barcode !== role) side.ambiguous = true;
  side.barcode = role;
}

function verifiedTimeline({ layout, handle, race }, archived) {
  if (!currentFullGroupLayout(layout, archived, handle, race)) return undefined;
  // Keep the verification metadata and any unknown fields out of both files.
  const { activeSeconds, truncated, changes } = layout;
  return { activeSeconds, truncated, changes: changes.map(({ slot, atSec, action, types }) =>
    ({ slot, atSec, action, types })) };
}

function selectCopy(side, signature, timeline) {
  // Match the live preference for a verified timeline, then signature coverage.
  const rank = (timeline ? 1000 : 0) + 100 * signature.version + 10 * ["controlGroups", "camera", "build", "actions"]
    .filter((key) => signature[key]).length + ["flow", "rapidIntervals", "pace", "targeting"]
    .filter((key) => signature.actions?.[key]).length + (timeline && !timeline.truncated ? 0.5 : 0);
  const tie = sha(JSON.stringify({ signature, timeline }));
  if (side.rank > rank || (side.rank === rank && side.tie <= tie)) return false;
  side.rank = rank;
  side.tie = tie;
  return true;
}

async function scan(db, stage, counts) {
  const matches = new Map();
  const files = new Map();
  const times = new Map();
  const games = cursor(db, COLLECTIONS.GAMES, {
    ...STATS_GAME_MATCH, isResumedFromReplay: { $ne: true },
    userId: { $type: "string", $ne: "" },
    matchFormat: { $in: ["1v1", null] }, playerCount: { $in: [2, null] },
    $or: [{ "myPlaySignature.version": { $in: [1, 2, 3] } }, { "opponent.playSignature.version": { $in: [1, 2, 3] } }],
  }, {
    date: 1, durationSec: 1, duration: 1, "replayFile.sha256": 1, playSignatureSha256: 1,
    myToonHandle: 1, myRace: 1, myDisplayName: 1, myPlaySignature: 1, myFullGroupLayout: 1,
    "opponent.pulseId": 1, "opponent.toonHandle": 1, "opponent.race": 1,
    "opponent.displayName": 1, "opponent.playSignature": 1, "opponent.fullGroupLayout": 1,
  });
  for await (const game of games) {
    counts.documents++;
    const opp = game.opponent;
    const us = toon(game.myToonHandle);
    const them = toon(opp?.toonHandle) || toon(opp?.pulseId);
    const timestamp = game.date instanceof Date ? Math.floor(game.date.getTime() / 1000) : NaN;
    const durationSec = game.durationSec ?? game.duration;
    const race = races.get(game.myRace);
    const other = races.get(opp?.race);
    if (!us || !them || us === them || (toon(opp.pulseId) && opp.pulseId !== them)
        || !(timestamp > 0) || !race || !other || !Number.isInteger(durationSec)
        || durationSec < 1 || durationSec > 86_400) {
      counts.invalidMetadata++;
      continue;
    }
    const participants = [
      { handle: us, race, role: nameRole(game.myDisplayName), raw: game.myPlaySignature, layout: game.myFullGroupLayout },
      { handle: them, race: other, role: nameRole(opp.displayName), raw: opp.playSignature, layout: opp.fullGroupLayout },
    ].sort((a, b) => a.handle < b.handle ? -1 : 1);
    const replayHash = sha(JSON.stringify([timestamp, ...participants.map((p) => p.handle)]));
    let match = matches.get(replayHash);
    if (!match) {
      match = { timestamp, durationSec, conflict: false, sides: participants.map((p) => ({
        handle: p.handle, race: p.race, barcode: null, ambiguous: false,
      })) };
      matches.set(replayHash, match);
      for (const p of participants) claim(times, p.handle + ":" + timestamp, match);
    }
    const archived = digest(game.replayFile?.sha256);
    const reported = digest(game.playSignatureSha256);
    if (archived && reported && archived !== reported) match.conflict = true;
    for (const key of [archived, reported]) if (key) claim(files, key, match);
    if (match.durationSec !== durationSec || participants.some((p, i) => p.race !== match.sides[i].race)) match.conflict = true;
    if (match.conflict) continue;
    for (const [i, p] of participants.entries()) {
      const side = match.sides[i];
      captureRole(side, p.role);
      if (!p.raw) continue;
      const signature = sanitizePlaySignature(p.raw);
      if (!signature || !isDeepStrictEqual(signature, p.raw)) { counts.invalidSignatures++; continue; }
      if (side.line !== undefined) counts.duplicatePerspectives++;
      const timeline = verifiedTimeline(p, archived);
      if (!selectCopy(side, signature, timeline)) continue;
      side.line = counts.staged++;
      await stage.append(JSON.stringify({
        replayHash, label: sha(p.handle), timestamp, durationSec, race: p.race,
        facingRace: participants[1 - i].race, signature, timeline,
      }) + "\n");
    }
  }
  return matches;
}

// Only the latest unambiguous replay spelling determines whether the
// character is hidden. A rename never turns one toon into two accounts.
function profilesFor(matches, counts) {
  const profiles = new Map();
  for (const match of matches.values()) {
    if (match.conflict) { counts.conflictingMatches++; continue; }
    for (const side of match.sides) {
      let profile = profiles.get(side.handle);
      if (!profile) {
        profile = { handle: side.handle, timestamp: 0, barcode: null, roles: new Set() };
        profiles.set(side.handle, profile);
      }
      if (side.line !== undefined && !side.ambiguous && side.barcode !== null) profile.roles.add(side.barcode);
      if (side.barcode !== null && profile.timestamp < match.timestamp) {
        profile.timestamp = match.timestamp;
        profile.barcode = side.ambiguous ? null : side.barcode;
      }
    }
  }
  for (const [key, profile] of profiles) {
    if (!profile.roles.has(profile.barcode)) profiles.delete(key);
  }
  for (const match of matches.values()) {
    if (match.conflict) continue;
    for (const side of match.sides) {
      if (side.line === undefined) continue;
      if (!profiles.has(side.handle) || side.barcode === null || side.ambiguous) {
        counts.unknownRole++;
        side.line = undefined;
      } else if (side.barcode !== profiles.get(side.handle).barcode) {
        // A rename cannot turn a formerly named game into a barcode game.
        counts.roleChanges++;
        side.line = undefined;
      }
    }
  }
  return profiles;
}

// Mirror the live database matcher's latest resolved moderation decision.
// Mongo can order by the tie-breaking _id without returning it or any notes.
async function omitRemoved(db, profiles, counts) {
  const decisions = cursor(db, COLLECTIONS.COMMUNITY_REPORTS,
    { targetType: "opponent", resolvedAt: { $ne: null } },
    { targetId: 1, resolution: 1 }).sort({ resolvedAt: -1, _id: -1 });
  const seen = new Set();
  for await (const decision of decisions) {
    if (!profiles.has(decision.targetId) || seen.has(decision.targetId)) continue;
    seen.add(decision.targetId);
    if (decision.resolution !== "remove") continue;
    profiles.delete(decision.targetId);
    counts.removedProfiles++;
  }
}

// Neither uploader-supplied character IDs nor text labels establish a
// relationship. Only the two authoritative caches bridge toon and Pulse IDs.
async function readPulse(db) {
  const byCid = new Map(), byToon = new Map(), links = new Map(), blocked = new Set();
  function register(handle, cid) {
    if (!handle || !cid) return;
    const a = byCid.get(cid), b = byToon.get(handle);
    if ((a && a !== handle) || (b && b !== cid)) {
      for (const value of [a, handle, cid, b]) if (value) blocked.add(value);
    }
    byCid.set(cid, handle);
    byToon.set(handle, cid);
  }
  const ids = { toonHandle: 1, pulseCharacterId: 1 };
  for await (const row of cursor(db, COLLECTIONS.PULSE_ACCOUNTS, {}, ids)) {
    register(toon(row.toonHandle), id(row.pulseCharacterId));
  }
  for await (const row of cursor(db, COLLECTIONS.PULSE_CHARACTER_LINKS, {}, { ...ids, accountId: 1, proId: 1 })) {
    const cid = id(row.pulseCharacterId);
    if (!cid) continue;
    if (row.toonHandle && !toon(row.toonHandle)) blocked.add(cid);
    register(toon(row.toonHandle), cid);
    const authorities = { account: id(row.accountId), pro: id(row.proId) };
    if (links.has(cid) && !isDeepStrictEqual(links.get(cid), authorities)) blocked.add(cid);
    links.set(cid, authorities);
  }
  return { byCid, byToon, links, blocked };
}

function exactEndpoint(value, keys, index) {
  const handles = new Set([toon(value?.toonHandle), toon(value?.pulseId)].filter(Boolean));
  const cids = new Set([id(value?.pulseCharacterId)].filter(Boolean));
  for (const key of Array.isArray(keys) ? keys : []) {
    if (typeof key !== "string") continue;
    if (key.startsWith("toon:") && toon(key.slice(5))) handles.add(key.slice(5));
    if (key.startsWith("pulse:") && id(key.slice(6))) cids.add(key.slice(6));
  }
  for (const cid of cids) if (index.byCid.has(cid)) handles.add(index.byCid.get(cid));
  for (const handle of handles) if (index.byToon.has(handle)) cids.add(index.byToon.get(handle));
  if (handles.size !== 1 || cids.size > 1 || [...cids].some((cid) => index.blocked.has(cid))) {
    for (const handle of handles) index.blocked.add(handle);
    return null;
  }
  return handles.values().next().value;
}

function add(map, key, member) {
  if (!key) return;
  if (!map.has(key)) map.set(key, new Set());
  map.get(key).add(member);
}

async function approved(db, index) {
  const reviews = new Map();
  const projection = { sourceKeys: 1, targetKeys: 1, groupKey: 1 };
  for (const endpoint of ["source", "target"]) {
    for (const field of ["toonHandle", "pulseId", "pulseCharacterId"]) projection[endpoint + "." + field] = 1;
  }
  for await (const row of cursor(db, COLLECTIONS.PLAYER_IDENTITIES, { active: true, kind: "link" }, projection)) {
    const source = exactEndpoint(row.source, row.sourceKeys, index);
    const target = exactEndpoint(row.target, row.targetKeys, index);
    if (!source || !target || source === target || typeof row.groupKey !== "string" || !row.groupKey.trim()) {
      if (source) index.blocked.add(source);
      continue;
    }
    const hit = index.links.get(index.byToon.get(target));
    if ((row.groupKey.startsWith("pro:") && hit?.pro && row.groupKey !== "pro:" + hit.pro)
        || (row.groupKey.startsWith("acct:") && hit?.account && row.groupKey !== "acct:" + hit.account)
        || (row.groupKey.startsWith("identity:toon:") && row.groupKey !== "identity:toon:" + target)) {
      index.blocked.add(source);
      continue;
    }
    const prev = reviews.get(source);
    if (prev && (prev.target !== target || prev.group !== row.groupKey)) index.blocked.add(source);
    reviews.set(source, { target, group: row.groupKey });
  }
  return reviews;
}

// Use direct evidence for each pair. Components are used only for consistent
// player assignment and conflict rejection, never to invent an indirect link.
async function collectLinks(db, profiles, matches, counts) {
  const index = await readPulse(db);
  const reviews = await approved(db, index);
  const groups = new Map();
  const parents = new Map();
  function root(handle) {
    let head = handle;
    while (parents.has(head)) head = parents.get(head);
    if (head !== handle) parents.set(handle, head);
    return head;
  }
  function join(a, b) {
    const first = root(a), second = root(b);
    if (first !== second) parents.set(second, first);
  }
  for (const profile of profiles.values()) {
    const cid = index.byToon.get(profile.handle);
    if (index.blocked.has(cid)) index.blocked.add(profile.handle);
    const hit = index.links.get(cid);
    profile.pro = hit?.pro;
    profile.account = hit?.account;
    if (hit?.pro) add(groups, "pro:" + hit.pro, profile.handle);
    if (hit?.account) add(groups, "acct:" + hit.account, profile.handle);
  }
  for (const members of groups.values()) {
    const first = members.values().next().value;
    for (const handle of members) join(first, handle);
  }
  for (const [source, { target }] of reviews) {
    if (!profiles.has(source) || !profiles.has(target)) {
      reviews.delete(source);
      continue;
    }
    if (!profiles.get(source).barcode || profiles.get(target).barcode || reviews.has(target)) {
      index.blocked.add(source);
      continue;
    }
    join(source, target);
  }
  const blocked = new Set();
  const reviewedGroup = new Map();
  for (const [source, { group }] of reviews) {
    const key = root(source);
    const cached = groups.get(group);
    const other = reviewedGroup.get(group) ?? (cached && root(cached.values().next().value));
    if (other && other !== key) { blocked.add(key); blocked.add(other); }
    reviewedGroup.set(group, key);
  }
  const components = new Map();
  for (const handle of profiles.keys()) {
    const key = root(handle);
    if (index.blocked.has(handle)) blocked.add(key);
    add(components, key, handle);
  }
  for (const match of matches.values()) {
    if (match.conflict) continue;
    const [a, b] = match.sides.map((side) => root(side.handle));
    if (a === b) blocked.add(a); // A single player cannot play themselves.
  }
  const links = [];
  for (const [key, members] of components) {
    if (members.size < 2) continue;
    const entries = [...members].map((h) => profiles.get(h));
    const pros = new Set(entries.map((entry) => entry.pro).filter(Boolean));
    const reviewed = new Set(entries.map((entry) => reviews.get(entry.handle)?.group).filter(Boolean));
    if (blocked.has(key) || pros.size > 1 || reviewed.size > 1) {
      counts.conflictingGroups++;
      continue;
    }
    const stable = [...reviewed][0] || (pros.size ? "pro:" + [...pros][0] : "acct:" + entries[0].account);
    const player = sha(stable);
    const targets = entries.filter((p) => !p.barcode);
    const directlyLinked = new Set();
    for (const a of entries.filter((p) => p.barcode)) {
      for (const b of targets) {
        const source = reviews.get(a.handle)?.target === b.handle ? "reviewed"
          : a.account && a.account === b.account ? "pulse_account"
          : a.pro && a.pro === b.pro ? "pulse_pro" : null;
        if (!source) continue;
        directlyLinked.add(a.handle);
        directlyLinked.add(b.handle);
        links.push({ barcode: sha(a.handle), known: sha(b.handle), player, source });
      }
    }
    // The evaluator removes all documented aliases from its absent-player
    // trial. An indirectly related sibling cannot stay in the background
    // as an unrelated player, nor can we promote it to a direct label.
    if (directlyLinked.size) {
      for (const handle of members) {
        if (!directlyLinked.has(handle)) {
          profiles.delete(handle);
          counts.omittedSiblings++;
        }
      }
    }
  }
  return links.sort((a, b) => a.barcode.localeCompare(b.barcode) || a.known.localeCompare(b.known));
}

async function publish(folder, spool, matches, profiles, links, counts) {
  const keep = new Map();
  for (const match of matches.values()) {
    if (match.conflict) continue;
    for (const side of match.sides) {
      if (side.line === undefined || !profiles.has(side.handle)) continue;
      keep.set(side.line, side.barcode);
    }
  }
  const out = await writer(path.join(folder, "corpus.json"));
  try {
    await out.append('{"source":"database_signatures","rows":[');
    let line = -1;
    for await (const record of createInterface({ input: createReadStream(spool), crlfDelay: Infinity })) {
      if (!keep.has(++line)) continue;
      const barcode = keep.get(line);
      const row = JSON.parse(record);
      await out.append((counts.rows ? ",\n" : "") + JSON.stringify({ ...row, barcode }));
      if (row.timeline) counts.timelines++;
      counts.rows++;
      if (barcode) counts.barcodeRows++;
    }
    if (counts.rows !== keep.size) throw new Error("incomplete_export");
    await out.append("]}\n");
  } finally { await out.close(); }
  await fs.writeFile(path.join(folder, "links.json"), JSON.stringify({ links }) + "\n", { flag: "wx", mode: 0o600 });
}

async function extractDatabase(db, folder) {
  const counts = { documents: 0, invalidMetadata: 0, invalidSignatures: 0, duplicatePerspectives: 0,
    conflictingMatches: 0, conflictingGroups: 0, staged: 0, unknownRole: 0, roleChanges: 0,
    removedProfiles: 0, omittedSiblings: 0, rows: 0, barcodeRows: 0, timelines: 0 };
  await fs.mkdir(folder, { mode: 0o700 });
  const spool = path.join(folder, ".perspectives.jsonl");
  const stage = await writer(spool);
  try {
    let matches;
    try { matches = await scan(db, stage, counts); } finally { await stage.close(); }
    const profiles = profilesFor(matches, counts);
    await omitRemoved(db, profiles, counts);
    const links = await collectLinks(db, profiles, matches, counts);
    await publish(folder, spool, matches, profiles, links, counts);
    return { ...counts, profiles: profiles.size, links: links.length, players: new Set(links.map((r) => r.player)).size };
  } finally { await fs.unlink(spool); }
}

async function main() {
  const { values } = parseArgs({ options: { output: { type: "string" } } });
  if (!values.output || !process.env.MONGODB_URI) {
    process.stderr.write("Set MONGODB_URI and run node tools/identity/extract_database.cjs --output <new-private-directory>\n");
    process.exitCode = 2;
    return;
  }
  const client = new MongoClient(process.env.MONGODB_URI, {
    appName: "SC2Tools read-only alias audit", maxPoolSize: 2, serverSelectionTimeoutMS: 8_000,
    readConcern: { level: "majority" },
  });
  try {
    await client.connect();
    const summary = await extractDatabase(client.db(process.env.MONGODB_DB || DEFAULTS.DB_NAME), values.output);
    process.stdout.write(JSON.stringify(summary) + "\n");
  } finally { await client.close(); }
}

if (require.main === module) main().catch(() => {
  // Mongo errors can include credentials, hostnames or account values.
  process.stderr.write("Database audit failed. Check read access and choose a new private output directory.\n");
  process.exitCode = 1;
});

module.exports = { extractDatabase };
