"use strict";

// Local blind evaluation only. Labels define partitions and ground truth.
// The production screen and scorer receive gameplay and opaque game IDs.
const fs = require("node:fs");
const { createHash } = require("node:crypto");
const { parseArgs } = require("node:util");
const { prepareGroups } = require("./evaluate_corpus.cjs");
const { vectorFor } = require("../../apps/api/src/services/communityFingerprints");
const { centerVectors, isLowActivity } = require("../../apps/api/src/services/opponentFingerprintScreen");
const { fingerprint, population, incompatiblePace } = require("../../apps/api/src/services/opponentRaceFingerprint");
const { identifyRoutines, routineMatch, preferRoutine, routineBonus } = require("../../apps/api/src/services/opponentRoutines");
const { findAssignmentTiming, preferAssignmentTiming } = require("../../apps/api/src/services/opponentAssignmentTiming");
const { openingStyleReport, refineShortlist } = require("../../apps/api/src/services/opponentOpeningStyle");
const { crossMatch, RECENT_GAMES } = require("../../apps/api/src/services/opponentRaceComparison");
const { openingSignal, openingContext, adjustOpening } = require("../../apps/api/src/services/opponentShortOpening");
const { validGroupLayout } = require("../../apps/api/src/services/opponentGroupChanges");
const {
  scoreCandidate, candidateSort, assessCandidates,
} = require("../../apps/api/src/services/opponentIdentityMatcher");

const SOURCES = ["reviewed", "pulse_pro", "pulse_account"];
const CORPORA = ["real_sc2_replays", "public_sc2_replays", "database_signatures"];
const FOLDS = ["development", "holdout"];
const digest = (value) => createHash("sha256").update(value).digest("hex");
const isDigest = (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);

function splitFor(player) {
  const bucket = Number.parseInt(digest("sc2-alias-split-v1:" + player).slice(0, 8), 16);
  return bucket % 5 === 0 ? "holdout" : "development";
}

function readLinks(manifest) {
  if (!Array.isArray(manifest?.links) || !manifest.links.length) throw new Error("Missing links");
  const accounts = new Map();
  const players = new Map();
  const barcodes = new Set();
  const known = new Set();
  for (const link of manifest.links) {
    if (![link?.barcode, link?.known, link?.player].every(isDigest)
      || !SOURCES.includes(link.source) || link.barcode === link.known) throw new Error("Invalid alias link");
    for (const account of [link.barcode, link.known]) {
      if (accounts.has(account) && accounts.get(account) !== link.player) throw new Error("Conflicting player assignments");
      accounts.set(account, link.player);
    }
    if (barcodes.has(link.known) || known.has(link.barcode)) throw new Error("Conflicting account roles");
    barcodes.add(link.barcode);
    known.add(link.known);
    if (!players.has(link.player)) players.set(link.player, { targets: [], hashes: new Set(), sources: new Set() });
    players.get(link.player).sources.add(link.source);
  }
  return { accounts, players, barcodes };
}

function evidence(row, gameId) {
  if (row.timeline != null && !validGroupLayout(row.timeline, 512)) throw new Error("Invalid timeline");
  return {
    gameId, date: new Date(row.timestamp * 1000), durationSec: row.durationSec, myRace: row.facingRace,
    opponent: { race: row.race, playSignature: row.signature, timeline: row.timeline },
  };
}

function gameplay(games) {
  return fingerprint(games.map(({ opponent, myRace }) => ({
    signature: opponent.playSignature, timeline: opponent.timeline, facingRace: myRace,
  })));
}

function center(games) {
  return centerVectors(games.map((game) => vectorFor(game.opponent.playSignature)).filter(Boolean));
}

function prepare(corpus, manifest, fullPool) {
  if (!CORPORA.includes(corpus?.source) || !Array.isArray(corpus.rows)) throw new Error("Unsupported corpus");
  const { accounts, players, barcodes } = readLinks(manifest);
  const { groups, validRows, invalidSignatures, duplicateRows } = prepareGroups(corpus.rows, 1);
  if (invalidSignatures) throw new Error("Invalid signatures");
  const hidden = new Set(barcodes);
  const files = new Map();
  // Assign a shared replay to one fold only. A barcode perspective has
  // priority over a reference, and a linked main over a background player.
  for (const rows of groups.values()) {
    const label = rows[0].label;
    const player = accounts.get(label);
    const owner = player || "background:" + label;
    const priority = barcodes.has(label) ? 2 : player ? 1 : 0;
    for (const row of rows) {
      if (row.barcode !== undefined && typeof row.barcode !== "boolean") throw new Error("Invalid barcode flag");
      if (row.barcode) hidden.add(label);
      const file = files.get(row.replayHash);
      const id = file?.id ?? "game-" + files.size;
      if (player) players.get(player).hashes.add(id);
      if (!file || priority > file.priority || (priority === file.priority && label < file.label)) {
        files.set(row.replayHash, { id, label, priority, fold: splitFor(owner) });
      }
    }
  }
  const folds = new Map(FOLDS.map((fold) => [fold, { players: [], profiles: [], excludedSharedRows: 0 }]));
  for (const [player, group] of players) folds.get(splitFor(player)).players.push({ player, ...group });
  for (const rows of groups.values()) {
    const { label, race } = rows[0];
    const player = accounts.get(label) || "background:" + label;
    const fold = splitFor(player);
    const pool = folds.get(fold);
    const target = barcodes.has(label);
    if (hidden.has(label) && !target) continue;
    const games = [];
    for (const row of rows) {
      const file = files.get(row.replayHash);
      // All copies of a query game stay out of every candidate profile.
      // If two barcodes share a game, use it for only one player's query.
      if ((!fullPool && file.fold !== fold) || (file.priority === 2 && file.label !== label)) {
        pool.excludedSharedRows++;
        continue;
      }
      // Keep validation, account links and shared-file exclusions intact.
      // Only usable play counts toward query depth and recent-game limits.
      const game = evidence(row, file.id);
      if (!isLowActivity(row.signature)) games.push(game);
    }
    if (!games.length) continue;
    if (target) players.get(player).targets.push({ games, race, order: digest("tie:" + label) });
    else {
      const vector = center(games);
      if (vector) pool.profiles.push({ player, race, games, fp: gameplay(games), order: digest("tie:" + label) });
    }
  }
  // Optional post-freeze stress test. Queries still belong to one fold,
  // but face every eligible reference rather than a reduced candidate set.
  if (fullPool) {
    const profiles = FOLDS.flatMap(name => folds.get(name).profiles);
    for (const pool of folds.values()) pool.profiles = profiles;
  }
  return { folds, validRows, duplicateRows };
}

// Unknown searches remove the whole player before shortlisting. A different
// account's perspective on any of the removed player's games is removed too.
function rank(query, profiles, removed) {
  const cohort = [];
  for (const profile of profiles) {
    if (profile.race !== query.race || profile.player === removed?.player) continue;
    let { games, fp } = profile;
    if (removed && games.some((g) => removed.hashes.has(g.gameId))) {
      games = games.filter((g) => !removed.hashes.has(g.gameId));
      fp = gameplay(games);
    }
    // Compare the surviving games before computing any pool-wide evidence.
    // A disqualified true reference stays a miss in the retrieval denominator.
    if (!fp.games || incompatiblePace(query.fp, fp)) continue;
    const singles = () => games.length === 1 ? [] : games.slice(0, RECENT_GAMES).map(game => gameplay([game]));
    const recent = games === profile.games ? (profile.recent ??= singles()) : singles();
    cohort.push({ profile, games, fp, recent });
  }
  // Rebuild the population for absent-player trials. No alias or label
  // enters feature extraction, frequency calculation or pair comparison.
  const fingerprints = cohort.map(row => row.fp);
  const frequencies = population(fingerprints);
  const routines = identifyRoutines(query.fp, fingerprints);
  const observed = cohort.map(row => ({ ...row, rank: crossMatch(query.fp, row.fp, row.recent, frequencies),
    signal: openingSignal(query.fp, row.fp, row.recent) })).filter(row => row.rank !== null);
  const context = openingContext(query.fp, observed.map(row => row.signal));
  const hit = context ? null : findAssignmentTiming(query.fp, fingerprints);
  const ranked = observed.map(row => {
    const base = adjustOpening(row.rank, row.signal, context);
    const bonus = context ? 0 : Math.min(1 - base, routineBonus(query.fp, row.fp, routines));
    return { ...row, rank: base + bonus, bonus };
  })
    .sort((a, b) => b.rank - a.rank || a.profile.order.localeCompare(b.profile.order));
  const shortlist = ranked.slice(0, 64);
  // Reserve the last detailed comparison for a timing match outside the
  // shortlist without changing its gameplay score or admitting a missing row.
  if (hit) {
    const index = ranked.findIndex(row => row.fp === hit.profile);
    if (index >= shortlist.length) shortlist[shortlist.length - 1] = ranked[index];
  }
  const scored = [];
  for (const { profile, games, fp, rank, bonus } of shortlist) {
    const score = scoreCandidate(query.games.slice(0, 24), games.slice(0, 24), query.games[0].myRace[0]);
    if (score && fp === hit?.profile) score.evidence.assignmentTiming = hit.evidence;
    if (score && !context) score.evidence.openingStyle = openingStyleReport(query.fp, fp);
    if (score) scored.push({ profile, score: { ...score, routineBonus: Math.round(bonus * 1e6) / 1e6,
      routineMatch: routineMatch(fp, routines),
      shortOpening: !!context, recentRank: score.rankScore,
      rankScore: Math.round(rank * 1e6) / 1e6 } });
  }
  refineShortlist(scored.map(row => row.score));
  scored.sort((a, b) => candidateSort(a.score, b.score) || a.profile.order.localeCompare(b.profile.order));
  const ordered = scored.map(row => row.score);
  preferRoutine(ordered);
  preferAssignmentTiming(ordered);
  if (ordered[0]?.routinePriority || ordered[0]?.assignmentTimingPriority) {
    scored.unshift(...scored.splice(scored.findIndex(row => row.score === ordered[0]), 1));
  }
  // A second account is a rival until the decision is complete. Using the
  // answer key to remove it first can turn an ambiguous tie into a lead.
  const lead = ordered.length > 0 && assessCandidates(ordered, false).status === "lead";
  // Only the reporting step counts repeated players once.
  const people = new Map();
  for (const { profile, score } of scored) {
    if (!people.has(profile.player)) people.set(profile.player, score);
  }
  return { lead, ranking: [...people.keys()], comparable: ranked.length };
}

function metric(count, total) {
  if (!total) return { count, total, rate: null, wilson95: null };
  const z = 1.959963984540054;
  const p = count / total;
  const denominator = 1 + z * z / total;
  const center = (p + z * z / (2 * total)) / denominator;
  const half = z * Math.sqrt((p * (1 - p) + z * z / (4 * total)) / total) / denominator;
  return { count, total, rate: p, wilson95: [count ? Math.max(0, center - half) : 0,
    count === total ? 1 : Math.min(1, center + half)] };
}

function evaluateFold(pool, targetGames, eventNames) {
  const skipped = { insufficientBarcodeHistory: 0, noSameRaceReference: 0, missingVector: 0 };
  const provenance = Object.fromEntries(SOURCES.map((source) => [source, 0]));
  let queries = 0, top1 = 0, top5 = 0, leads = 0, correct = 0, informative = 0;
  let unknown = 0, unknownLeads = 0;
  let missedNameMatches = 0, absentNameMatches = 0;
  for (const group of pool.players) {
    const targets = group.targets.filter((t) => t.games.length >= (targetGames === "available" ? 1 : targetGames));
    if (!targets.length) { skipped.insufficientBarcodeHistory++; continue; }
    const races = new Set(pool.profiles.filter((p) => p.player === group.player).map((p) => p.race));
    const eligible = targets.filter((t) => races.has(t.race));
    if (!eligible.length) { skipped.noSameRaceReference++; continue; }
    // Choose one account/race per person by recency alone, never by fit.
    eligible.sort((a, b) => b.games[0].date - a.games[0].date || a.order.localeCompare(b.order));
    const { games, race } = eligible[0];
    const query = { race, games: targetGames === "available" ? games : games.slice(0, targetGames) };
    query.fp = gameplay(query.games);
    if (!query.fp.games) { skipped.missingVector++; continue; }
    const present = rank(query, pool.profiles);
    const absent = rank(query, pool.profiles, group);
    const index = present.ranking.indexOf(group.player);
    // Optional post-ranking annotation for public tournaments only. An
    // unverified event nickname never changes the ranks or the ground truth.
    if (eventNames) {
      if (index !== 0 && eventNames.get(present.ranking[0]) === group.player) missedNameMatches++;
      if (absent.lead && eventNames.get(absent.ranking[0]) === group.player) absentNameMatches++;
    }
    queries++;
    if (present.ranking.length >= 2) informative++;
    if (index === 0) top1++;
    if (index >= 0 && index < 5) top5++;
    if (present.lead) {
      leads++;
      if (index === 0) correct++;
    }
    if (absent.comparable) {
      unknown++;
      if (absent.lead) unknownLeads++;
    }
    for (const source of group.sources) provenance[source]++;
  }
  return {
    linkedPlayers: pool.players.length, profiles: pool.profiles.length, excludedSharedRows: pool.excludedSharedRows,
    skipped, evaluatedBySource: provenance, queries, informativeQueries: informative,
    known: {
      top1: metric(top1, queries), top5: metric(top5, queries),
      leadCoverage: metric(leads, queries), leadPrecision: metric(correct, leads),
      wrongLeadRate: metric(leads - correct, queries),
    },
    unknown: { noComparableProfiles: queries - unknown, leadRate: metric(unknownLeads, unknown) },
    ...(eventNames ? { unverifiedEventNames: { missedNameMatches, absentNameMatches } } : {}),
  };
}

function evaluateAliases(corpus, manifest, { targetGames = 1, split = "holdout", eventNames, fullPool = false } = {}) {
  if (targetGames !== "available" && (!Number.isInteger(targetGames) || targetGames < 1 || targetGames > 20)) throw new Error("Invalid query depth");
  if (typeof fullPool !== "boolean") throw new Error("Invalid pool option");
  if (![...FOLDS, "all"].includes(split)) throw new Error("Invalid split");
  const { folds, validRows, duplicateRows } = prepare(corpus, manifest, fullPool);
  const results = {};
  for (const fold of split === "all" ? FOLDS : [split]) results[fold] = evaluateFold(folds.get(fold), targetGames, eventNames);
  return {
    formatVersion: 1, evaluation: "blind_cross_account_retrieval", calibrated: false,
    source: corpus.source, validRows, duplicateRows, split, targetGames, fullPool, results,
  };
}

if (require.main === module) {
  try {
    const { values, positionals } = parseArgs({
      options: { "target-games": { type: "string" }, split: { type: "string" }, "full-pool": { type: "boolean" } }, allowPositionals: true,
    });
    const [corpus, manifest, output] = positionals;
    if (!corpus || !manifest || positionals.length > 3) throw new Error("Invalid arguments");
    const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
    const report = evaluateAliases(read(corpus), read(manifest), {
      targetGames: values["target-games"] === "available" ? "available" : Number(values["target-games"] ?? 1),
      split: values.split, fullPool: values["full-pool"],
    });
    const json = JSON.stringify(report, null, 2) + "\n";
    if (output) fs.writeFileSync(output, json, { flag: "wx" });
    process.stdout.write(json);
    if (!Object.values(report.results).some((fold) => fold.queries)) process.exitCode = 1;
  } catch {
    // Validation and I/O errors can contain private labels or manifest paths.
    process.stderr.write("Alias audit failed. Check corpus, links, options and use a new output path.\n");
    process.exitCode = 1;
  }
}

module.exports = { evaluateAliases, splitFor, metric };
