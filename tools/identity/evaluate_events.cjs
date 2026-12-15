"use strict";

// Mask event names before scoring. Exact roster names are a test proxy for
// tournament entrants on separate event servers, never a ladder identity link.
const fs = require("node:fs");
const { createHash } = require("node:crypto");
const { parseArgs } = require("node:util");
const { prepareGroups } = require("./evaluate_corpus.cjs");
const { metric } = require("./evaluate_aliases.cjs");
const { scoreCandidate, candidateSort, assessCandidates, MIN_CREDIBLE_PATTERN_MATCH } =
  require("../../apps/api/src/services/opponentIdentityMatcher");
const { vectorFor } = require("../../apps/api/src/services/communityFingerprints");
const { screenDistance, centerVectors, isLowActivity } = require("../../apps/api/src/services/opponentFingerprintScreen");
const roster = require("../../apps/api/data/player-channel-pulse-seeds.json").entries;
const hash = (input) => createHash("sha256").update(input).digest("hex");

function profiles(events, directory, publicToons) {
  const names = new Map();
  for (const { displayName, proId } of directory) {
    if (typeof displayName !== "string" || !displayName || !proId) throw new Error("Invalid directory entry");
    const key = hash(displayName);
    const id = String(proId);
    names.set(key, names.has(key) && names.get(key) !== id ? null : id);
  }
  const handles = new Map(), files = new Map();
  const verified = new Map();
  for (const { toonHandle, proId } of publicToons) {
    if (!/^\d+-S2-\d+-\d+$/.test(toonHandle) || !Number.isSafeInteger(proId) || proId <= 0) {
      throw new Error("Invalid public mapping");
    }
    const key = hash(toonHandle);
    if (verified.has(key) && verified.get(key) !== proId) throw new Error("Contradictory public mapping");
    verified.set(key, proId);
  }
  const result = [];
  for (const [index, event] of events.entries()) {
    if (event?.source !== "public_sc2_replays" || !Array.isArray(event.rows) || !event.rows.length) {
      throw new Error("Expected a public event");
    }
    const { groups, invalidSignatures } = prepareGroups(event.rows);
    if (invalidSignatures) throw new Error("Invalid event signatures");
    let first = Infinity, last = -Infinity;
    // Check every perspective before dropping any unusable identity labels.
    // A missing or mixed name must not hide a replay shared across events.
    for (const { timestamp, replayHash, barcode, label, nameHash } of event.rows) {
      if (barcode !== undefined && typeof barcode !== "boolean") throw new Error("Invalid barcode flag");
      if (files.has(replayHash) && files.get(replayHash) !== index) throw new Error("Shared replay between events");
      files.set(replayHash, index);
      first = Math.min(first, timestamp);
      last = Math.max(last, timestamp);
      if (typeof nameHash !== "string" || !/^[a-f0-9]{64}$/.test(nameHash)
        || (handles.has(label) && handles.get(label) !== nameHash)) handles.set(label, null);
      else handles.set(label, nameHash);
    }
    for (const rows of groups.values()) {
      const { nameHash, label, race } = rows[0];
      if (!handles.get(label)) continue;
      // An event may include both a public ladder handle and temporary
      // tournament accounts. Avoid treating known alts as impostors.
      const listed = names.get(nameHash);
      if (listed && verified.has(label) && String(listed) !== String(verified.get(label))) continue;
      const pro = verified.get(label) || listed;
      const player = pro ? "roster-" + pro : "unlinked-" + label;
      const games = rows.filter(r => !isLowActivity(r.signature)).map(r => ({
        gameId: r.replayHash, date: new Date(r.timestamp * 1000), durationSec: r.durationSec,
        myRace: r.facingRace, opponent: { race, playSignature: r.signature },
      }));
      result.push({ index, label, race, first, last, games, files: rows.map(r => r.replayHash), player, linked: !!pro,
        verified: verified.has(label), barcode: rows.some(r => r.barcode) });
    }
  }
  return result.filter(p => handles.get(p.label)).sort((a, b) => b.last - a.last || b.games.length - a.games.length);
}

const center = games => centerVectors(games.map(g => vectorFor(g.opponent.playSignature)).filter(Boolean));

function rank(query, pool, removedHashes) {
  const vec = center(query.games);
  const shortlist = [];
  for (const profile of pool) {
    if (profile.race !== query.race || (removedHashes && profile.player === query.player)) continue;
    const games = removedHashes ? profile.games.filter(g => !removedHashes.has(g.gameId)) : profile.games;
    const distance = screenDistance(vec, center(games));
    if (Number.isFinite(distance)) shortlist.push({ distance, profile, games });
  }
  shortlist.sort((a, b) => a.distance - b.distance || a.profile.label.localeCompare(b.profile.label));
  const scored = [];
  for (const { profile, games, distance } of shortlist.slice(0, 64)) {
    const score = scoreCandidate(query.games, games.slice(0, 24), query.games[0].myRace[0]);
    if (!score || score.patternMatch < MIN_CREDIBLE_PATTERN_MATCH) continue;
    scored.push({ player: profile.player, distance, ...score });
  }
  scored.sort(candidateSort);
  // Identity labels are used only after ranking to avoid treating two
  // earlier appearances by a player as two different people.
  const unique = new Map();
  for (const score of scored) if (!unique.has(score.player)) unique.set(score.player, score);
  const ranked = [...unique.values()];
  return {
    comparable: shortlist.length, people: new Set(shortlist.map(s => s.profile.player)).size,
    rank: ranked.findIndex(s => s.player === query.player) + 1,
    lead: ranked.length > 0 && assessCandidates(ranked, false).status === "lead",
  };
}

function evaluateEvents(events, count = 1, directory = roster, publicToons = []) {
  if (!Number.isInteger(count) || count < 1 || count > 20) throw new Error("Invalid depth");
  const all = profiles(events, directory, publicToons);
  const players = new Set();
  let first = 0, five = 0, leads = 0, correct = 0, absentLeads = 0, absent = 0;
  const pools = [], people = [];
  let linkedByHandle = 0;
  for (const p of all) {
    if (!p.linked || p.games.length < count || players.has(p.player)) continue;
    const earlier = all.filter(r => r.last < p.first);
    const pool = earlier.filter(r => r.games.length && r.label !== p.label && !r.barcode);
    if (!pool.some(r => r.race === p.race && r.player === p.player)) continue;
    const query = { ...p, games: p.games.slice(0, count) };
    const hit = rank(query, pool);
    if (hit.people < 5) continue;
    players.add(p.player);
    if (p.verified && pool.some(r => r.verified && r.player === p.player && r.race === p.race)) linkedByHandle++;
    pools.push(hit.comparable);
    people.push(hit.people);
    if (hit.rank === 1) first++;
    if (hit.rank > 0 && hit.rank <= 5) five++;
    if (hit.lead) { leads++; if (hit.rank === 1) correct++; }
    // Remove both perspectives of every earlier game by this player, even
    // those on the query account itself or a barcode excluded from the pool.
    const removed = new Set(earlier.filter(r => r.player === p.player).flatMap(r => r.files));
    const miss = rank(query, pool, removed);
    if (miss.comparable) { absent++; if (miss.lead) absentLeads++; }
  }
  const n = players.size;
  return {
    evaluation: "masked_tournament_name_proxy", calibrated: false, events: events.length,
    rows: events.reduce((total, event) => total + event.rows.length, 0), targetGames: count,
    eligiblePlayers: n, linkedByHandle, sameRacePoolRange: n ? [Math.min(...pools), Math.max(...pools)] : [],
    sameRacePlayerRange: n ? [Math.min(...people), Math.max(...people)] : [],
    top1: metric(first, n), top5: metric(five, n), leadCoverage: metric(leads, n),
    leadPrecision: metric(correct, leads), absentLeadRate: metric(absentLeads, absent),
  };
}

if (require.main === module) {
  try {
    const { positionals: files, values } = parseArgs({ options: { roster: { type: "string" } }, allowPositionals: true });
    const publicToons = values.roster ? JSON.parse(fs.readFileSync(values.roster, "utf8")) : [];
    if (files.length < 2) throw new Error("Provide two events");
    const events = files.map(f => JSON.parse(fs.readFileSync(f, "utf8")));
    const reports = [1, 3, 5].map(n => evaluateEvents(events, n, roster, publicToons));
    process.stdout.write(JSON.stringify(reports, null, 2) + "\n");
    if (!reports[0].eligiblePlayers) process.exitCode = 1;
  } catch {
    process.stderr.write("Event audit failed. Use separate, valid public tournament extracts.\n");
    process.exitCode = 1;
  }
}

module.exports = { evaluateEvents };
